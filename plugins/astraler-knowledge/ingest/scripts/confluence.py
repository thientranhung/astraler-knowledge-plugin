#!/usr/bin/env python3
"""Put one Confluence page into a batch, from the saved answer of the Atlassian MCP tool getConfluenceContent.

    uv run --with pyyaml python3 confluence.py <batch> --response <file.json> --key <key> --status <status>
        [--platform none] [--loai "Confluence page"] [--owner "<name>"] [--site <host>]

<file.json> is the tool's answer for  detail: "full", content_format: "markdown", saved by a tool exactly as it
came (never retyped: a retyped page can change a number). The page id, title, body and version all come from that
one file; none can be passed by hand, so the version in the knowledge base is the version of the text in it.

It writes  sources/<batch>/confluence/<page id>.md  (frontmatter + the page's markdown, unchanged) and
sources/<batch>/confluence/<page id>.json  (the answer, for the review), and adds or replaces the page's row in
batches/<batch>/manifest.csv  with  version = the Confluence version number,  confluence_page_id  and  source_url.
`tom_tat` is left empty: write it (English, from the page only), then run prepare.py as for any batch.

Fetching by REST with an Atlassian API token is not built (no token to test it with, 2026-12-10).
"""
import argparse
import csv
import json
import sys
import unicodedata
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import knowledge_root  # noqa: E402

SITE = "astralertechnology.atlassian.net"
STATUSES = ("draft", "review", "final", "superseded")
COLUMNS = ["file_goc", "key", "tieu_de", "loai", "version", "is_latest", "status", "platform", "doc_date", "ngon_ngu",
           "nguon", "owner", "ngay_review", "tom_tat", "thay_cho", "loai_bo", "hoi_lai", "ghi_chu",
           "confluence_page_id", "source_url"]


def clean_title(title: str) -> str:
    """Confluence titles here start with status marks ("🟢 💰 [PRD] …"): drop leading symbols, keep the words."""
    i = 0
    while i < len(title) and (title[i].isspace() or unicodedata.category(title[i]) in ("So", "Sk", "Cs", "Mn", "Cf")):
        i += 1
    return title[i:].strip()


def page_of(answer: dict) -> dict:
    """The fields this script needs, or SystemExit saying what the saved answer lacks."""
    d = answer.get("data", answer) if isinstance(answer, dict) else {}
    body = d.get("body") or {}
    version = ((d.get("metadata") or {}).get("version") or {})
    problems = []
    if not str(d.get("id", "")).isdigit():
        problems.append("no numeric page id")
    if d.get("status") not in (None, "current"):
        problems.append(f"page status is {d.get('status')!r}, not 'current'")
    if body.get("format") != "markdown" or not (body.get("value") or "").strip():
        problems.append('no markdown body (call getConfluenceContent with detail "full", content_format "markdown")')
    if not isinstance(version.get("number"), int):
        problems.append("no metadata.version.number")
    if not (d.get("title") or "").strip():
        problems.append("no title")
    if problems:
        raise SystemExit("not a usable getConfluenceContent answer: " + "; ".join(problems))
    return {"id": str(d["id"]), "title": d["title"].strip(), "body": body["value"], "version": version["number"],
            "date": str(version.get("createdAt") or "")[:10]}


def add_page(root: Path, batch: str, answer: dict, key: str, status: str, platform: str = "none",
             loai: str = "Confluence page", owner: str = "", site: str = SITE) -> dict:
    if status not in STATUSES:
        raise SystemExit(f"--status must be one of {', '.join(STATUSES)}")
    if not key.endswith(".md") or not (key.startswith("co/") or key.startswith("prj/")):
        raise SystemExit("--key must be co/….md or prj/<slug>/….md")
    p = page_of(answer)
    url = f"https://{site}/wiki/pages/viewpage.action?pageId={p['id']}"
    title = clean_title(p["title"])
    src = root / "sources" / batch / "confluence"
    src.mkdir(parents=True, exist_ok=True)
    front = {"title": title, "version": p["version"], "confluence_page_id": p["id"], "source_url": url, "doc_date": p["date"]}
    head = "---\n" + "".join(f"{k}: {json.dumps(v, ensure_ascii=False)}\n" for k, v in front.items()) + "---\n\n"
    (src / f"{p['id']}.md").write_text(head + p["body"].rstrip("\n") + "\n", encoding="utf-8")
    (src / f"{p['id']}.json").write_text(json.dumps(answer, ensure_ascii=False, indent=1), encoding="utf-8")

    row = dict.fromkeys(COLUMNS, "")
    row.update(file_goc=f"sources/{batch}/confluence/{p['id']}.md", key=key, tieu_de=title, loai=loai,
               version=str(p["version"]), is_latest="true", status=status, platform=platform, doc_date=p["date"],
               ngon_ngu="en", nguon="Confluence", owner=owner, confluence_page_id=p["id"], source_url=url)
    manifest = root / "batches" / batch / "manifest.csv"
    rows, fields = [], list(COLUMNS)
    if manifest.exists():
        with open(manifest, encoding="utf-8", newline="") as f:
            rd = csv.DictReader(f)
            rows = list(rd)
            fields = list(rd.fieldnames or []) + [c for c in COLUMNS if c not in (rd.fieldnames or [])]
    old = next((r for r in rows if r.get("key") == key), None)
    if old and old.get("confluence_page_id") not in ("", None, p["id"]):
        raise SystemExit(f"{key} is already the row of Confluence page {old['confluence_page_id']}")
    if old and str(old.get("version")) == row["version"]:
        row["tom_tat"] = old.get("tom_tat", "")       # same version, same text: the summary still holds
    rows = [r for r in rows if r.get("key") != key] + [row]
    manifest.parent.mkdir(parents=True, exist_ok=True)
    with open(manifest, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fields, restval="")
        w.writeheader(); w.writerows(rows)
    return row


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("batch")
    ap.add_argument("--response", required=True, help="saved answer of getConfluenceContent (detail full, markdown)")
    ap.add_argument("--key", required=True)
    ap.add_argument("--status", required=True, help=" | ".join(STATUSES))
    ap.add_argument("--platform", default="none")
    ap.add_argument("--loai", default="Confluence page")
    ap.add_argument("--owner", default="")
    ap.add_argument("--site", default=SITE)
    a = ap.parse_args()
    try:
        answer = json.loads(Path(a.response).read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise SystemExit(f"cannot read {a.response} as JSON: {e}")
    row = add_page(knowledge_root(), a.batch, answer, a.key, a.status, a.platform, a.loai, a.owner, a.site)
    print(f"{row['key']}: Confluence page {row['confluence_page_id']} v{row['version']} ({row['doc_date']}) → {row['file_goc']}")
    print(f"  title: {row['tieu_de']}")
    if not row["tom_tat"]:
        print("  still to do: tom_tat in the manifest (English, from the page only), then prepare.py")


if __name__ == "__main__":
    main()
