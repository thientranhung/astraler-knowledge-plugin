"""Find the knowledge admin's data folder: the one that holds brief.yaml, batches/ and the generated key tree.

Order, first folder that contains brief.yaml wins (a set variable without brief.yaml is an error):
  1. $ASTRALER_KNOWLEDGE_ROOT
  2. $ASTRA_KNOWLEDGE_ROOT          (the name before 2026-11-14, still read)
  3. the current folder
  4. ./knowledge/ai-search
  5. ./ai-search

The scripts live in the plugin; the data lives in the admin's own repo, never in the plugin folder
(a plugin update replaces the plugin folder).
"""
import os
import re
import sys
from pathlib import Path

ENV_VARS = ("ASTRALER_KNOWLEDGE_ROOT", "ASTRA_KNOWLEDGE_ROOT")
CWD_CANDIDATES = (".", "knowledge/ai-search", "ai-search")


def knowledge_root() -> Path:
    tried = []
    for name in ENV_VARS:
        val = os.environ.get(name)
        if not val:
            continue
        if (Path(val) / "brief.yaml").is_file():
            return Path(val).resolve()
        # Stop here rather than fall back: upload.py publishes from whatever folder is found.
        sys.exit(f"astraler-knowledge: ${name}={val} has no brief.yaml. Fix or unset it.")
    for c in CWD_CANDIDATES:
        if (Path(c) / "brief.yaml").is_file():
            return Path(c).resolve()
        tried.append(str(Path(c).resolve()))
    sys.exit("astraler-knowledge: no data folder found (a folder holding brief.yaml). Set ASTRALER_KNOWLEDGE_ROOT "
             "to it, or run from it or from the repo that has knowledge/ai-search/. Looked in:\n  " + "\n  ".join(tried))


PIN = re.compile(r"^(#{1,6} .*?)[ \t]*\{#[^}\s]+\}[ \t]*$")


def strip_heading_pins(text: str) -> str:
    """Drop `{#id}` anchor pins at the end of Markdown headings, outside code fences.

    Docs sites pin heading anchors (`## Market Power {#mp}`); in an upload copy the pin is noise in the chunk
    title and the body. Used on the ingest copy only, never on the source document (2026-11-19).
    """
    out, fence = [], False
    for line in text.split("\n"):
        if line.strip().startswith(("```", "~~~")):
            fence = not fence
        out.append(line if fence else PIN.sub(r"\1", line))
    return "\n".join(out)


class ListingError(RuntimeError):
    """The item listing could not be read whole; nothing built on it (prune, counts) may run."""


def list_all_pages(fetch, per_page: int = 50, tries: int = 5, sleep=None) -> list[dict]:
    """Every item of a paged Cloudflare listing, or ListingError.

    `fetch(page)` returns the parsed JSON of one page and may raise (connection reset, bad JSON). A page counts only
    when `success` is true; a failed, rate-limited or empty-by-error page is retried with backoff, never read as the
    last page. At the end the count must equal `result_info.total_count` when the API gives one: a short list made
    prune report "0 stale" with 916 left (App Inception, 2026-11-19).
    """
    import time
    sleep = sleep or time.sleep
    out, page, total = [], 1, None
    while True:
        for attempt in range(tries):
            try:
                r = fetch(page)
            except Exception as e:  # noqa: BLE001 - network or JSON error: retry this page
                r = {"success": False, "errors": [{"message": type(e).__name__}]}
            if isinstance(r, dict) and r.get("success"):
                break
            sleep(min(2 ** attempt * 2, 30))
        else:
            msg = "; ".join(str(e.get("message", "")) for e in (r.get("errors") or []) if isinstance(e, dict))
            raise ListingError(f"page {page} failed {tries} times ({msg or 'no success'}); listing incomplete")
        res = r.get("result") or []
        out += res
        info = r.get("result_info") or {}
        if info.get("total_count") is not None:
            total = int(info["total_count"])
        if len(res) < per_page or (total is not None and len(out) >= total):
            break
        page += 1
    if total is not None and len(out) != total:
        raise ListingError(f"listed {len(out)} items, the API reports {total}; the items changed during listing, "
                           "or a page was short. Run again when uploads and deletes have finished")
    return out
