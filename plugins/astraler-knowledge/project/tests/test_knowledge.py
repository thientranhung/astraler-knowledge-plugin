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


def _lumo(tmp_path):
    root = tmp_path / "lumo"
    (root / "docs").mkdir(parents=True)
    write(root / "docs", "prd.md", DOC)
    kbdir = kb.init(root, "lumo", ["docs"], "vi", False)
    with (kbdir / "issues.md").open("a", encoding="utf-8") as f:
        f.write("| I-001 | docs/prd.md | 7 hay 3 ngày | high | open | PM |\n| I-002 | docs/prd.md | typo | low | fixed | PM |\n")
    return root, kbdir


def test_documents_carry_maturity_changelog_and_open_issues(tmp_path):
    root, kbdir = _lumo(tmp_path)
    docs = {d["path"]: d for d in kb.documents(kb.load_config(kbdir))}
    warn = docs["knowledge/issues.md"]
    assert warn["kind"] == "warning" and "I-001" in warn["content"] and "I-002" not in warn["content"]
    assert docs["docs/prd.md"]["read"] is False and docs["docs/prd.md"]["maturity"] == "review"
    assert docs["knowledge/open.md"]["maturity"] == "review" and docs["knowledge/decisions.md"]["maturity"] == "final"
    assert docs["knowledge/CHANGELOG.md"]["kind"] == "changelog" and "## 0.1.0 · 20" in docs["knowledge/CHANGELOG.md"]["content"]
    before = docs["docs/prd.md"]["file_hash"]
    (root / "docs" / "prd.md").write_text(DOC.replace("Gói 100 coin.", "Gói 200 coin."), encoding="utf-8")
    after = {d["path"]: d for d in kb.documents(kb.load_config(kbdir))}["docs/prd.md"]["file_hash"]
    assert after != before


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
    assert kb.not_english(cfg) == ["docs/vi.md"]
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


def test_export_source_version_from_docs_site_then_knowledge_yaml(tmp_path):
    """A source with no `version:` takes docsVersion (astra-docs.config.json), else knowledge.yaml source_version."""
    import json
    root, kbdir = _lumo(tmp_path)
    cfg = kb.load_config(kbdir)
    cfg.data["source_version"] = "1.2.0"
    src = {r["nguon"]: r for r in kb.export(cfg, tmp_path / "a", "b", "2026-11-16")}["lumo: docs/prd.md"]
    assert src["version"] == "1.2.0" and src["hoi_lai"] == "" and "knowledge.yaml source_version" in src["ghi_chu"]
    (root / "astra-docs.config.json").write_text(json.dumps({"docsVersion": "4.0.1"}), encoding="utf-8")
    rows = kb.export(cfg, tmp_path / "c", "b", "2026-11-16")
    src = {r["nguon"]: r for r in rows}["lumo: docs/prd.md"]
    assert src["version"] == "4.0.1" and "docsVersion" in src["ghi_chu"]
    led = {r["nguon"]: r for r in rows}["lumo: knowledge/decisions.md"]
    assert led["version"] == "0.1.0"                  # cards and ledgers keep kb_version


def test_export_title_drops_anchor_pin(tmp_path):
    """A docs-site H1 `# Title {#id}` gives the manifest title `Title`; the file itself is copied unchanged."""
    root, kbdir = _lumo(tmp_path)
    prd = root / "docs" / "prd.md"
    text = prd.read_text(encoding="utf-8")
    prd.write_text(re.sub(r"(?m)^# .*$", "# Pinned {#pinned}", text, count=1), encoding="utf-8")
    cfg = kb.load_config(kbdir)
    out = tmp_path / "out"
    src = {r["nguon"]: r for r in kb.export(cfg, out, "b", "2026-11-19")}["lumo: docs/prd.md"]
    assert src["tieu_de"] == "Pinned"
    assert "{#pinned}" in (out / "files" / "docs" / "prd.md").read_text(encoding="utf-8")


def test_export_title_from_frontmatter_first(tmp_path):
    """A docs-site page names itself in `title:` and may have no `# ` line: that title wins, not the file stem."""
    root, kbdir = _lumo(tmp_path)
    prd = root / "docs" / "prd.md"
    fm, body_lines, _ = kb.split_frontmatter(prd.read_text(encoding="utf-8"))
    body = "\n".join(l for l in body_lines if not l.startswith("# "))
    lines = ["---"] + [f"{k}: {v}" for k, v in fm.items() if k != "title"] + ["title: Paywall PRD", "---", ""]
    prd.write_text("\n".join(lines) + body, encoding="utf-8")
    cfg = kb.load_config(kbdir)
    src = {r["nguon"]: r for r in kb.export(cfg, tmp_path / "out", "b", "2026-11-25")}["lumo: docs/prd.md"]
    assert src["tieu_de"] == "Paywall PRD"


def test_unquoted_all_digit_hash_still_matches():
    """YAML reads an unquoted all-digit hash as an int (and 0 + digits 0-7 as octal); it still matches."""
    import yaml
    for h in ("608746132551", "012345670123", "3f1c9a0b77de", "018946132551"):
        loaded = yaml.safe_load(f"hash: {h}")["hash"]
        assert kb.hash_matches(loaded, h), h
        assert not kb.hash_matches(loaded, "608746132552")
    assert not kb.hash_matches(True, "608746132551")
