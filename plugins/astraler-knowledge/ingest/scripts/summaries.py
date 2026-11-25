"""Summaries (tom_tat) of a batch: reuse the last batch's, list what is left to write, check them.

    uv run --with pyyaml python3 <plugin>/ingest/scripts/summaries.py <batch> --from <old batch>   # reuse
    uv run --with pyyaml python3 <plugin>/ingest/scripts/summaries.py <batch> --check              # before prepare

Reuse: a row with no tom_tat takes the old batch's tom_tat for the same key when the two cleaned sources are at
least 90% alike (common.similarity, on common.clean_source of each) and the old summary is English. The manifest's
ghi_chu says where it came from. A reused summary with a word or id the old source had and the new one lost is
listed, because the term may have been renamed. Rows still without a summary go to
batches/<batch>/tom_tat-todo.json (key, file, similarity, the old summary) for whoever writes them.
Spark did this by hand on its 2026-11-18 and 11-24 batches; most pages had not changed.

Check: every Markdown row that prepare.py would upload has a tom_tat, in English, with no id or number its
source lacks. Exit 1 when one fails. Nothing is sent anywhere.
"""
import argparse
import csv
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from common import (clean_source, knowledge_root, looks_vietnamese, renamed_terms, similarity,  # noqa: E402
                    summary_terms_missing)


def read_rows(path: Path) -> list[dict]:
    return list(csv.DictReader(open(path, encoding="utf-8")))


def write_rows(path: Path, rows: list[dict]) -> None:
    with open(path, "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
        w.writeheader(); w.writerows(rows)


def source_text(content: Path, row: dict) -> str | None:
    p = content / row["file_goc"]
    return p.read_text(encoding="utf-8") if p.is_file() and p.suffix == ".md" else None


def uploads(row: dict) -> bool:
    return row["key"].endswith(".md") and not (row.get("loai_bo") or row.get("hoi_lai"))


def reuse(rows: list[dict], old: list[dict], content: Path, old_batch: str, threshold: float):
    """Fill empty tom_tat from `old` in place. Returns (reused, todo, renamed)."""
    by_key = {r["key"]: r for r in old if r.get("tom_tat")}
    reused, todo, renamed = [], [], []
    for r in rows:
        if not uploads(r) or r.get("tom_tat"):
            continue
        new_text = source_text(content, r)
        o = by_key.get(r["key"])
        ratio, old_text = 0.0, None
        if o and new_text is not None and not looks_vietnamese(o["tom_tat"]):
            old_text = source_text(content, o)
            if old_text is not None:
                ratio = similarity(clean_source(old_text), clean_source(new_text))
        if ratio >= threshold:
            r["tom_tat"] = o["tom_tat"]
            note = f"tom_tat từ {old_batch} (giống {ratio:.2f})"
            r["ghi_chu"] = f"{r['ghi_chu']}; {note}" if r.get("ghi_chu") else note
            reused.append(r["key"])
            gone = renamed_terms(o["tom_tat"], old_text, new_text)
            if gone:
                renamed.append((r["key"], gone))
        else:
            todo.append({"key": r["key"], "file_goc": r["file_goc"], "similarity": round(ratio, 3),
                         "old_tom_tat": (o or {}).get("tom_tat", "")})
    return reused, todo, renamed


def check(rows: list[dict], content: Path) -> list[tuple[str, str]]:
    bad = []
    for r in rows:
        if not uploads(r):
            continue
        t = r.get("tom_tat", "").strip()
        if not t:
            bad.append((r["key"], "no tom_tat")); continue
        if looks_vietnamese(t):
            bad.append((r["key"], "tom_tat is not English"))
        src = source_text(content, r)
        if src is not None:
            gone = summary_terms_missing(t, src)
            if gone:
                bad.append((r["key"], "not in the source: " + ", ".join(gone)))
    return bad


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("batch")
    ap.add_argument("--from", dest="old", help="the previous batch of the same documents")
    ap.add_argument("--threshold", type=float, default=0.9, help="how alike the cleaned sources must be (default 0.9)")
    ap.add_argument("--check", action="store_true", help="check every summary; changes nothing")
    a = ap.parse_args(argv)
    root = knowledge_root()
    content = root.parent                                    # file_goc is written from here (ai-search/sources/…)
    manifest = root / "batches" / a.batch / "manifest.csv"
    rows = read_rows(manifest)
    if a.check:
        bad = check(rows, content)
        for k, why in bad:
            print(f"  {k}: {why}")
        print(f"{sum(uploads(r) for r in rows)} summaries checked, {len(bad)} to fix")
        return 1 if bad else 0
    if not a.old:
        ap.error("give --from <old batch> to reuse, or --check")
    old = read_rows(root / "batches" / a.old / "manifest.csv")
    reused, todo, renamed = reuse(rows, old, content, a.old, a.threshold)
    write_rows(manifest, rows)
    out = manifest.parent / "tom_tat-todo.json"
    out.write_text(json.dumps(todo, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"reused {len(reused)} from {a.old}; {len(todo)} still to write → {out}")
    for k, terms in renamed:
        print(f"  check (no longer in the source, renamed?): {k}: {', '.join(terms)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
