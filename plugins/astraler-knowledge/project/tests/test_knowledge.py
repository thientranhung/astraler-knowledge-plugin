"""Run: uv run --with pytest --with pyyaml pytest -q plugins/astraler-knowledge/project/tests"""
import re
import sys
import unicodedata
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import knowledge as kb  # noqa: E402

DOC = """---
status: gửi duyệt
---

Lời mở đầu.

# Spark · PRD

## 1. Spark là gì

Một app.

### Ai dùng

Người trẻ.

## 2. Mobile app

```md
# not a heading
```

### Mua coin

Gói 100 coin.

## 7. Bản đầu không làm

Không có web.

## Admin {#admin}

### Mua coin

Admin xem giao dịch.
"""


def write(tmp, name, text, newline="\n"):
    p = tmp / name
    p.write_bytes(text.replace("\n", newline).encode("utf-8"))
    return p


def test_ids_and_fences(tmp_path):
    d = kb.parse_doc(write(tmp_path, "a.md", DOC))
    ids = list(d.sections)
    assert ids[:5] == ["_preamble", "Spark · PRD", "Spark · PRD (lead)", "§1", "§1 (lead)"]
    assert "not a heading" not in ids
    assert "§2 › Mua coin" in ids and "Admin › Mua coin" in ids
    assert "Admin" in ids


def test_editing_one_section_leaves_siblings(tmp_path):
    a = kb.parse_doc(write(tmp_path, "a.md", DOC))
    b = kb.parse_doc(write(tmp_path, "b.md", DOC.replace("Không có web.", "Không có web, không có iPad.")))
    assert a.sections["§7"].hash != b.sections["§7"].hash
    assert a.sections["§2"].hash == b.sections["§2"].hash
    assert a.sections["§1"].hash == b.sections["§1"].hash
    assert a.sections["Spark · PRD"].hash != b.sections["Spark · PRD"].hash  # parent includes §7


def test_subsection_change_moves_parent(tmp_path):
    a = kb.parse_doc(write(tmp_path, "a.md", DOC))
    b = kb.parse_doc(write(tmp_path, "b.md", DOC.replace("Gói 100 coin.", "Gói 200 coin.")))
    assert a.sections["§2"].hash != b.sections["§2"].hash
    assert a.sections["§7"].hash == b.sections["§7"].hash


def test_frontmatter_only_moves_file_hash(tmp_path):
    a = kb.parse_doc(write(tmp_path, "a.md", DOC))
    b = kb.parse_doc(write(tmp_path, "b.md", DOC.replace("gửi duyệt", "chốt")))
    assert a.file_hash != b.file_hash
    assert all(a.sections[k].hash == b.sections[k].hash for k in a.sections)


def test_crlf_nfd_trailing_space_same_hash(tmp_path):
    a = kb.parse_doc(write(tmp_path, "a.md", DOC))
    nfd = unicodedata.normalize("NFD", DOC).replace("Một app.", "Một app.   ")
    b = kb.parse_doc(write(tmp_path, "b.md", nfd, newline="\r\n"))
    assert a.file_hash != "" and {k: s.hash for k, s in a.sections.items()} == {k: s.hash for k, s in b.sections.items()}


def test_init_and_check(tmp_path):
    root = tmp_path / "proj"
    (root / "docs").mkdir(parents=True)
    src = write(root / "docs", "prd.md", DOC)
    kbdir = kb.init(root, "demo", ["docs"], "vi", False)
    cfg = kb.load_config(kbdir)
    r = kb.check(cfg)
    assert r.errors == [] and r.stale == []
    assert any("not cited" in w for w in r.warnings)

    h2 = kb.section_hash(kb.parse_doc(src), "§2")
    (kbdir / "cards" / "coin.md").write_text(
        f"---\nid: coin\ntopic: coin\nstatus: final\nupdated: 2026-11-12\nsources:\n"
        f"  - file: docs/prd.md\n    section: \"§2\"\n    hash: {h2}\n---\n\n- Gói 100 coin [open O-001]\n",
        encoding="utf-8")
    r = kb.check(cfg)
    assert any("O-001" in e for e in r.errors)  # open point not in open.md
    assert any("above its least mature" in w for w in r.warnings)  # final > review

    with (kbdir / "open.md").open("a", encoding="utf-8") as f:
        f.write(f"| O-001 | Giá gói? | 100 | | PM | | | docs/prd.md#§2@{h2} | open |\n")
    assert kb.check(cfg).errors == []

    src.write_text(DOC.replace("Gói 100 coin.", "Gói 200 coin."), encoding="utf-8")
    stale = kb.check(cfg).stale
    assert len(stale) == 2 and all("§2" in s for s in stale)  # the card and the open point


def test_bad_ledger_status(tmp_path):
    root = tmp_path / "p"
    root.mkdir()
    kbdir = kb.init(root, "demo", ["docs"], "vi", False)
    with (kbdir / "questions.md").open("a", encoding="utf-8") as f:
        f.write("| Q-001 | 2026-11-12 | dev | Slack | ? | | maybe |\n| Q-001 | 2026-11-12 | dev | Slack | ? | | answered → A-001 |\n")
    errs = kb.check(kb.load_config(kbdir)).errors
    assert any("status `maybe`" in e for e in errs)
    assert any("used twice" in e for e in errs)
    assert any("A-001" in e for e in errs)


def test_init_refuses_existing(tmp_path):
    (tmp_path / "kb").mkdir()
    try:
        kb.init(tmp_path, "demo", ["docs"], "vi", False)
    except SystemExit as e:
        assert "already exists" in str(e)
    else:
        raise AssertionError("init overwrote an existing knowledge/")


def test_legacy_kb_and_label_markers(tmp_path):
    root = tmp_path / "old"
    (root / "kb" / "cards").mkdir(parents=True)
    (root / "kb" / "gaps.md").write_text("| ID |\n|---|\n", encoding="utf-8")
    (root / "kb" / "cards" / "c.md").write_text(
        "---\nid: c\ntopic: t\nstatus: tạm\nupdated: 2026-11-12\nsources: []\n---\n- Giá 100 [tạm] và [chốt 05/11]; [link](x.md); [final 2026-11-05 · a.md §1]\n",
        encoding="utf-8")
    r = kb.check(kb.load_config(root / "kb", required=False))
    assert any("kb/kb.yaml: missing" in e for e in r.errors)
    assert any("gaps.md" in w for w in r.warnings)
    assert any("status `tạm`" in e for e in r.errors)
    marks = [e for e in r.errors if "line marker" in e]
    assert len(marks) == 2  # [tạm] and [chốt …]; the link and the [final …] marker pass
    kb.init(root, "old", ["docs"], "vi", force=True)
    assert (root / "kb" / "kb.yaml").is_file() and (root / "kb" / "gaps.md").is_file()


def test_lead_is_narrow(tmp_path):
    a = kb.parse_doc(write(tmp_path, "a.md", DOC))
    b = kb.parse_doc(write(tmp_path, "b.md", DOC.replace("Gói 100 coin.", "Gói 200 coin.")))
    assert a.sections["Spark · PRD"].hash != b.sections["Spark · PRD"].hash
    assert a.sections["Spark · PRD (lead)"].hash == b.sections["Spark · PRD (lead)"].hash
    assert "Admin (lead)" in a.sections and "§7 (lead)" not in a.sections


def test_bad_yaml_card_and_suggest(tmp_path):
    root = tmp_path / "p"
    (root / "docs" / "en").mkdir(parents=True)
    (root / "docs" / "img").mkdir()
    (root / "docs" / "diagrams").mkdir()
    (root / "docs" / "diagrams" / "style.md").write_text("# no status\n", encoding="utf-8")
    for n in ("ban-giao-a.md", "ban-giao-b.md"):
        (root / "docs" / n).write_text("---\nstatus: archived\n---\n# x\n", encoding="utf-8")
    write(root / "docs", "prd.md", DOC)
    kbdir = kb.init(root, "demo", ["docs"], "vi", False)
    cfg = kb.load_config(kbdir)
    s = kb.suggest(cfg)
    assert set(s["exclude"]["docs"]) == {"img", "diagrams", "ban-giao-*"}
    assert s["translations"] == [{"lang": "en", "path": "docs/en"}]
    (kbdir / "cards" / "c.md").write_text("---\nid: c\ntopic: coin: gói\n---\n", encoding="utf-8")
    assert any("not valid YAML" in e for e in kb.check(cfg).errors)


class FakeRemote:
    """Stands in for a project KB Worker's write routes (legacy, retired 2026-11-15; contract: docs/history/kb-api-v3.md)."""

    def __init__(self):
        self.docs, self.calls, self.questions = {}, [], []

    def call(self, method, path, body=None):
        self.calls.append((method, path))
        if (method, path) == ("GET", "/docs"):
            return [{"path": p, "file_hash": d["file_hash"]} for p, d in self.docs.items()]
        if path == "/ingest-doc":
            self.docs[body["path"]] = body
            return {"status": "ok"}
        if path == "/delete-doc":
            self.docs.pop(body["path"], None)
            return {"status": "ok"}
        if path.startswith("/questions?"):
            return [q for q in self.questions if q["status"] == "open"]
        if path.startswith("/questions/"):
            q = next(q for q in self.questions if q["id"] == int(path.rsplit("/", 1)[1]))
            q.update(body)
            return {"status": "ok"}
        raise AssertionError(path)


def _lumo(tmp_path):
    root = tmp_path / "lumo"
    (root / "docs").mkdir(parents=True)
    write(root / "docs", "prd.md", DOC)
    kbdir = kb.init(root, "lumo", ["docs"], "vi", False)
    with (kbdir / "issues.md").open("a", encoding="utf-8") as f:
        f.write("| I-001 | docs/prd.md | 7 hay 3 ngày | high | open | PM |\n| I-002 | docs/prd.md | typo | low | fixed | PM |\n")
    return root, kbdir


def test_push_sends_only_changes(tmp_path):
    root, kbdir = _lumo(tmp_path)
    cfg, r = kb.load_config(kbdir), FakeRemote()
    dry = kb.push(cfg, r, send=False)
    assert r.docs == {} and "docs/prd.md" in dry["push"]
    first = kb.push(cfg, r, send=True)
    warn = r.docs["knowledge/issues.md"]
    assert warn["kind"] == "warning" and "I-001" in warn["content"] and "I-002" not in warn["content"]
    assert r.docs["docs/prd.md"]["read"] is False and r.docs["docs/prd.md"]["maturity"] == "review"
    assert r.docs["knowledge/open.md"]["maturity"] == "review" and r.docs["knowledge/decisions.md"]["maturity"] == "final"
    assert r.docs["knowledge/CHANGELOG.md"]["kind"] == "changelog" and "## 0.1.0 · 20" in r.docs["knowledge/CHANGELOG.md"]["content"]
    again = kb.push(cfg, r, send=True)
    assert again["push"] == [] and again["delete"] == [] and again["unchanged"] == len(first["push"])
    (root / "docs" / "prd.md").write_text(DOC.replace("Gói 100 coin.", "Gói 200 coin."), encoding="utf-8")
    r.docs["docs/gone.md"] = {"file_hash": "x"}
    third = kb.push(cfg, r, send=True)
    assert third["push"] == ["docs/prd.md"] and third["delete"] == ["docs/gone.md"]


def test_pull_questions_once_and_close_on_push(tmp_path):
    root, kbdir = _lumo(tmp_path)
    cfg, r = kb.load_config(kbdir), FakeRemote()
    r.questions = [{"id": 7, "asked_by": "dev@astraler.com", "question": "Có dark mode | không?",
                    "created_at": "2026-11-12T10:00:00Z", "status": "open"}]
    assert kb.pull_questions(cfg, r) == ["Q-001"]
    assert kb.pull_questions(cfg, r) == []  # not added twice
    assert kb.check(cfg).errors == []
    q = (kbdir / "questions.md").read_text(encoding="utf-8")
    q = q.replace("| asked through the team KB | open |", "| asked through the team KB | answered → A-001 |")
    (kbdir / "questions.md").write_text(q, encoding="utf-8")
    with (kbdir / "answers.md").open("a", encoding="utf-8") as f:
        f.write("| A-001 | Dark mode? | Chưa có | PM | 2026-11-12 | | current |\n")
    res = kb.push(cfg, r, send=True)
    assert res["close_questions"] == [7] and r.questions[0]["status"] == "answered"
    assert r.questions[0]["answer_ref"] == "A-001"


def test_english_only_rule(tmp_path):
    root = tmp_path / "en"
    (root / "docs").mkdir(parents=True)
    write(root / "docs", "prd.md", "---\nstatus: review\n---\n\n# Lumo PRD\n\n## 1. Trial\n\nThe free trial lasts seven days for every new account on iOS and Android.\n")
    kbdir = kb.init(root, "lumo", ["docs"], "en", False)
    cfg = kb.load_config(kbdir)
    assert not any("not in English" in e for e in kb.check(cfg).errors)
    write(root / "docs", "vi.md", DOC)
    errs = kb.check(cfg).errors
    assert any("docs/vi.md: not in English" in e for e in errs)
    try:
        kb.push(cfg, FakeRemote(), send=True)
    except SystemExit as e:
        assert "docs/vi.md" in str(e)
    else:
        raise AssertionError("push sent Vietnamese text")
    assert kb.looks_vietnamese(DOC) and not kb.looks_vietnamese("event `paywall_shown` fires on Lumo Plus")


def test_new_name_and_legacy_kb_folder(tmp_path):
    """New projects get knowledge/ + knowledge.yaml; a project from before 2026-11-13 keeps kb/ + kb.yaml
    and every command still finds it from the project root."""
    new = tmp_path / "new"
    (new / "docs").mkdir(parents=True)
    d = kb.init(new, "demo", ["docs"], "en", False)
    assert d.name == "knowledge" and (d / "knowledge.yaml").is_file()
    y = (d / "knowledge.yaml").read_text(encoding="utf-8")
    assert "prefix: prj/demo/" in y and not re.search(r"(?m)^\s+url:", y)
    assert kb.load_config(new).kb == d.resolve()

    old = tmp_path / "old"
    (old / "docs").mkdir(parents=True)
    (old / "kb").mkdir()
    d = kb.init(old, "legacy", ["docs"], "en", force=True)
    assert d.name == "kb" and (d / "kb.yaml").is_file() and not (d / "knowledge.yaml").exists()
    cfg = kb.load_config(old)
    assert cfg.kb == d.resolve() and cfg.data["project"] == "legacy"
    assert kb.check(cfg).errors == []


def test_export_batch_for_astraler_knowledge(tmp_path):
    """`export` packs what a push would send into files/ + manifest.csv for the knowledge admin's data folder."""
    import csv
    root, kbdir = _lumo(tmp_path)
    cfg = kb.load_config(kbdir)
    out = tmp_path / "out"
    rows = kb.export(cfg, out, "lumo-20261113", "2026-11-13")
    by = {r["nguon"].split(": ", 1)[1]: r for r in rows}
    src = by["docs/prd.md"]
    assert src["key"] == "prj/lumo/src/docs/prd.md" and src["status"] == "review"
    assert src["hoi_lai"] == "thiếu version"          # the source has no `version:`: the admin must ask
    assert src["file_goc"] == "ai-search/sources/lumo-20261113/files/docs/prd.md"
    led = by["knowledge/decisions.md"]
    assert led["key"] == "prj/lumo/kn/decisions.md" and led["version"] == "0.1.0" and led["hoi_lai"] == ""
    assert (out / "files" / "docs" / "prd.md").is_file() and (out / "files" / "knowledge" / "issues.md").is_file()
    head = (out / "manifest.csv").read_text(encoding="utf-8").splitlines()[0].split(",")
    assert head == kb.MANIFEST_COLS
    assert len(list(csv.DictReader(open(out / "manifest.csv", encoding="utf-8")))) == len(rows)
    assert all(len(r["key"]) <= 128 for r in rows)
