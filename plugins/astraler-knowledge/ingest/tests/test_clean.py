"""Cleaning the upload copy, the English check, lost lines and summary reuse (0.6.2). No network."""
import csv
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import common  # noqa: E402

PAGE = """---
title: Overview
---

:::note

Source: Mobile App PRD: 2. Users

:::

## Scope {#scope}

See the [glossary](../concepts/glossary.md#producer) and the [portal](https://docs.example.com/x).
The *first* release ships **coins** and `*not_italic*` stays.

![Paywall wireframe (2026-11-16)](/img/paywall.png) ![](/img/x.png)

:::note[Two-person templates are out of v1]

Kept: a real note.

:::

<details>
<summary>Mermaid source</summary>

```text
flowchart TB
    A["Open app"]
```

</details>

<details>
<summary>Why seven days</summary>

Kept: not a diagram.

</details>

```md
[keep](inside.md) *in code*
```
"""


def test_clean_source():
    stats = {}
    out = common.clean_source(PAGE, stats)
    assert stats == {"details": 1, "source_note": 1}
    assert "Source: Mobile App PRD" not in out and "Mermaid source" not in out and "flowchart" not in out
    assert "## Scope\n" in out
    assert "See the glossary and the [portal](https://docs.example.com/x)." in out
    assert "The first release ships **coins** and `*not_italic*` stays." in out
    assert "(Image: Paywall wireframe (2026-11-16))" in out and "/img/x.png" not in out
    assert "Kept: a real note." in out and "Kept: not a diagram." in out
    assert "[keep](inside.md) *in code*" in out
    assert "\n\n\n" not in out


def test_italics_but_not_globs():
    assert common.clean_source("The *first* release, (*really*).") == "The first release, (really)."
    assert common.clean_source("Files prd-*.md and bet-*.md stay.") == "Files prd-*.md and bet-*.md stay."
    assert common.clean_source("Price 4.99* applies; * not italic *") == "Price 4.99* applies; * not italic *"


def test_links_with_brackets_and_parens():
    s = "See [Create groups](<https://x.net/wiki/a#2.-Nh%C3%B3m-(Product-groups)>)."
    assert common.clean_source(s) == s                       # an http(s) link stays whole
    assert common.clean_source("A [page](../a(b).md#x), [ext](https://e.com/a_(b)) and ![alt](/i.png \"t\").") == \
        "A page, [ext](https://e.com/a_(b)) and (Image: alt)."
    assert common.clean_source("[x] (y) and [broken](no close") == "[x] (y) and [broken](no close"
    assert common.clean_source("[local](<my page.md>)") == "local"


def test_details_kept_unless_mermaid():
    keep = "<details>\n<summary>How mermaid colonies grow</summary>\n\nKept text.\n\n</details>\n"
    assert "Kept text." in common.clean_source(keep.replace("mermaid", "coral"))
    fenced = "<details>\n<summary>Diagram</summary>\n\n```text\nsequenceDiagram\n  A->>B: hi\n```\n\n</details>\n"
    assert "sequenceDiagram" not in common.clean_source(fenced)
    prose = "<details>\n<summary>Notes</summary>\n\nWe dropped mermaid diagrams in v2.\n\n</details>\n"
    assert "We dropped mermaid diagrams" in common.clean_source(prose)


def test_brief_instance(tmp_path):
    (tmp_path / "brief.yaml").write_text("account_id: x\ninstance: kb-inside   # internal how-to\n", encoding="utf-8")
    assert common.brief_instance(tmp_path) == "kb-inside"
    (tmp_path / "brief.yaml").write_text("namespace: astraler\n", encoding="utf-8")
    assert common.brief_instance(tmp_path) == "kb-mobile"


def test_looks_vietnamese():
    assert common.looks_vietnamese("Tài liệu mô tả ứng dụng cho người dùng mới.")
    assert common.looks_vietnamese("Quyết định")
    assert not common.looks_vietnamese("The PM (Thiện) decided the launch is in Q4 2026.")
    assert not common.looks_vietnamese("Café menu for Zoë")
    assert not common.looks_vietnamese("")


def test_lost_lines():
    assert common.lost_lines("a\n\nb\n| h |\n", "a\n| h |\nb") == []
    assert common.lost_lines("a\nb\nc", "a\nc") == ["b"]


def test_summary_terms():
    src = "REQ-87 is out of v1. A trial lasts 7 days. Discover was removed."
    assert common.summary_terms_missing("REQ-87 is out; trial is 7 days.", src) == []
    assert common.summary_terms_missing("REQ-88 and 14 days.", src) == ["REQ-88", "14"]
    assert common.summary_terms_missing("REQ-870 differs.", src) == ["REQ-870"]
    assert common.summary_terms_missing("REQ-87 and 88 were dropped.", "| REQ-87 | x |\n| REQ-88 | y |") == []
    assert common.summary_terms_missing("Costs 4.99.", "Costs 4.99 a week.") == []
    assert common.summary_terms_missing("Costs 4.", "Costs 4.99 a week.") == ["4"]
    assert common.renamed_terms("Discover shows REQ-87.", "Discover tab; REQ-87", "Home tab; REQ-87") == ["Discover"]


def _batch(root: Path, name: str, docs: dict[str, tuple[str, str]]) -> None:
    (root / "batches" / name).mkdir(parents=True)
    rows = []
    for key, (text, summary) in docs.items():
        f = root / "sources" / name / (key.replace("/", "_"))
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text(text, encoding="utf-8")
        rows.append({"file_goc": f"ai-search/sources/{name}/{f.name}", "key": key, "tom_tat": summary,
                     "loai_bo": "", "hoi_lai": "", "ghi_chu": ""})
    with open(root / "batches" / name / "manifest.csv", "w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(rows[0])); w.writeheader(); w.writerows(rows)


def test_summaries_reuse_and_check(tmp_path, monkeypatch):
    root = tmp_path / "ai-search"
    root.mkdir()
    (root / "brief.yaml").write_text("instance: test\n", encoding="utf-8")
    monkeypatch.setenv("ASTRALER_KNOWLEDGE_ROOT", str(root))
    same = "\n".join(f"Line {i} of the page." for i in range(40))
    _batch(root, "old", {"prj/x/a.md": (same + "\nDiscover tab.", "Covers the Discover tab."),
                         "prj/x/b.md": ("Old text.", "Old summary."),
                         "prj/x/c.md": (same, "Tóm tắt cũ bằng tiếng Việt cho trang này.")})
    _batch(root, "new", {"prj/x/a.md": (same + "\nHome tab.", ""),
                         "prj/x/b.md": ("Completely new text.", ""),
                         "prj/x/c.md": (same, "")})
    import summaries
    assert summaries.main(["new", "--from", "old"]) == 0
    rows = {r["key"]: r for r in csv.DictReader(open(root / "batches/new/manifest.csv", encoding="utf-8"))}
    assert rows["prj/x/a.md"]["tom_tat"] == "Covers the Discover tab." and "from old" not in rows["prj/x/a.md"]["ghi_chu"]
    assert "tom_tat từ old" in rows["prj/x/a.md"]["ghi_chu"]
    assert rows["prj/x/b.md"]["tom_tat"] == "" and rows["prj/x/c.md"]["tom_tat"] == ""   # changed; Vietnamese
    todo = json.loads((root / "batches/new/tom_tat-todo.json").read_text(encoding="utf-8"))
    assert {t["key"] for t in todo} == {"prj/x/b.md", "prj/x/c.md"}
    assert summaries.main(["new", "--check"]) == 1          # two still empty
