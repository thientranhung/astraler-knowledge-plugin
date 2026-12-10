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


def brief_instance(root: Path, default: str = "kb-mobile") -> str:
    """The `instance:` line of brief.yaml (read without PyYAML, which prepare.py does not load): the key tree
    folder and the upload target. A data folder per instance (ai-search → kb-mobile, ai-inside → kb-inside, 2026-11-25)."""
    m = re.search(r"(?m)^instance:\s*([A-Za-z0-9_-]+)", (root / "brief.yaml").read_text(encoding="utf-8"))
    return m.group(1) if m else default


PIN = re.compile(r"^(#{1,6} .*?)[ \t]*\{#[^}\s]+\}[ \t]*$")


def confluence_ref(row: dict) -> str:
    """The tail of a part's `> Source:` line for a document taken from a Confluence page: the page id, the page
    version that was indexed, and its address. The Worker reads it back (logic.ts, parseConfluence) so a client can
    compare the indexed version with the page today. Empty for a row without `confluence_page_id`."""
    pid = (row.get("confluence_page_id") or "").strip()
    if not pid:
        return ""
    url = (row.get("source_url") or "").strip()
    return f" · Confluence: page_id={pid} version={str(row.get('version', '')).strip()}" + (f" url={url}" if url else "")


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


# ------------------------------------------------------------------ cleaning the upload copy (0.6.2)
# Docs-site pages carry markup that is noise in a search chunk. Measured by Spark on four batches (2026-11-16 to
# 11-24): pages shrink about 20% and results read cleaner. Used on the upload copy only (prepare.py), never on the
# source in sources/.

MERMAID_START = re.compile(r"^\s*(flowchart|graph|sequenceDiagram|stateDiagram(-v2)?|classDiagram|erDiagram|gantt|"
                           r"journey|pie|mindmap|timeline|gitGraph|quadrantChart|C4\w*)\b")
# *italic*: the opening star follows a space, the line start or an opening bracket or quote, and opens on a letter
# or digit, so a glob such as `prd-*.md … bet-*.md` or a footnote star keeps its stars.
ITALIC = re.compile(r"(?<![^\s(\[{\"'])\*(?=[A-Za-z0-9])([^*\n]+?)(?<![*\s])\*(?![*\w])")
CODE_SPAN = re.compile(r"(`+)(.+?)\1")


def _inline(line: str) -> str:
    """Images, internal links and *italics* in one line, leaving `code spans` alone."""
    out, pos = [], 0
    for m in CODE_SPAN.finditer(line):
        out.append(_inline_text(line[pos:m.start()]))
        out.append(m.group(0))
        pos = m.end()
    out.append(_inline_text(line[pos:]))
    return "".join(out)


def _destination(s: str, i: int) -> int | None:
    """End (index after the closing `)`) of a link destination that opens at s[i] == "(", or None.
    Handles `(<url with (parens) and spaces>)`, balanced parentheses in a bare url, and an optional "title"."""
    j = i + 1
    if j < len(s) and s[j] == "<":
        k = s.find(">", j)
        if k < 0:
            return None
        j = k + 1
    else:
        depth = 0
        while j < len(s) and not s[j].isspace():
            if s[j] == "(":
                depth += 1
            elif s[j] == ")":
                if depth == 0:
                    break
                depth -= 1
            j += 1
    m = re.compile(r"\s*(?:\"[^\"]*\"|'[^']*')?\s*\)").match(s, j)
    return m.end() if m else None


def _links(s: str) -> str:
    """Images and links of one stretch of text, with a real parser for the destination (a regex broke
    `[text](<https://…(Product-functional-groups)>)`, reported from kb-inside, 2026-11-25)."""
    out, i = [], 0
    while i < len(s):
        image = s.startswith("![", i)
        if not (image or (s[i] == "[" and (i == 0 or s[i - 1] != "!"))):
            out.append(s[i]); i += 1; continue
        t0 = i + (2 if image else 1)
        close = s.find("]", t0)
        if close < 0 or close + 1 >= len(s) or s[close + 1] != "(":
            out.append(s[i]); i += 1; continue
        end = _destination(s, close + 1)
        if end is None:
            out.append(s[i]); i += 1; continue
        text, dest = s[t0:close], s[close + 2:end - 1].strip().lstrip("<")
        if image:
            out.append(f"(Image: {text.strip()})" if text.strip() else "")
        elif re.match(r"(?i)https?://", dest):
            out.append(s[i:end])         # an http(s) link keeps its address: it can be the answer
        else:
            out.append(text)             # another page or an anchor: the text only
        i = end
    return "".join(out)


def _inline_text(s: str) -> str:
    return ITALIC.sub(r"\1", _links(s))


def _drop_block(lines: list[str]) -> bool:
    """A `<details>` that only holds a Mermaid source, or a `:::note` that only says where the page came from."""
    head = lines[0].strip()
    body = [l.strip() for l in lines[1:-1] if l.strip()]
    if head.startswith("<details"):
        summary = next((l for l in [head] + body if "<summary" in l), "")
        if "mermaid" in summary.lower():           # Spark's pages: <summary>Mermaid source</summary>
            return True
        # Or the block's first fence opens on a diagram keyword (```mermaid, or ```text + "flowchart TB").
        for i, l in enumerate(body):
            if l.startswith(("```", "~~~")):
                nxt = body[i + 1] if i + 1 < len(body) else ""
                return "mermaid" in l.lower() or bool(MERMAID_START.match(nxt))
        return False
    title = head[len(":::note"):].strip().strip("[]")
    return title.lower().startswith("source") or bool(body and body[0].lower().startswith("source:"))


def clean_source(text: str, stats: dict | None = None) -> str:
    """The upload copy of a Markdown page, without docs-site noise.

    - `<details>` blocks that hold a Mermaid source are dropped (the rendered picture says it once);
    - `:::note` blocks whose title or first line is "Source…" are dropped (where the page came from, not content);
    - images become `(Image: <alt>)`, or nothing without alt text;
    - a link to another page or an anchor keeps only its text; http(s) links stay;
    - `*italics*` lose their stars (`**bold**` stays);
    - heading pins `{#id}` are dropped (strip_heading_pins).
    Code fences and code spans are not touched. Three or more blank lines become one.
    `stats`, when given, counts what was dropped (`details`, `source_note`), so prepare.py can show it.
    """
    lines = strip_heading_pins(text).split("\n")
    out, i, fence = [], 0, False
    while i < len(lines):
        line = lines[i]
        s = line.strip()
        if s.startswith(("```", "~~~")):
            fence = not fence
            out.append(line); i += 1; continue
        if fence:
            out.append(line); i += 1; continue
        end = None
        if s.startswith("<details"):
            end = next((j for j in range(i, len(lines)) if "</details>" in lines[j]), None)
        elif s.startswith(":::note"):
            end = next((j for j in range(i + 1, len(lines)) if lines[j].strip() == ":::"), None)
        if end is not None and _drop_block(lines[i:end + 1]):
            if stats is not None:
                k = "details" if s.startswith("<details") else "source_note"
                stats[k] = stats.get(k, 0) + 1
            i = end + 1; continue
        out.append(_inline(line)); i += 1
    return re.sub(r"\n{3,}", "\n\n", "\n".join(out))


# Letters only Vietnamese uses (ă â đ ê ô ơ ư and the tone-marked vowels of Latin Extended Additional).
# French or German accents (é, ü) are not counted, so a name like "Café" passes.
VIETNAMESE = re.compile(r"[ăâđêôơưĂÂĐÊÔƠƯ\u1EA0-\u1EF9]")


def looks_vietnamese(text: str) -> bool:
    """True when a text reads as Vietnamese. Astraler knowledge is English only (2026-11-19).

    At least two words with Vietnamese letters, and they are 15% of the words or more: an English summary that
    names a person ("Thiện decided") passes, a Vietnamese sentence or title does not."""
    words = (text or "").split()
    vi = [w for w in words if VIETNAMESE.search(w)]
    return len(vi) >= 2 and len(vi) >= 0.15 * len(words)


def lost_lines(expected: str, got: str) -> list[str]:
    """Non-empty lines of `expected` that appear nowhere in `got` (after stripping), in order.
    prepare.py compares the cleaned source with its parts joined: a split must not drop text."""
    have = {l.strip() for l in got.split("\n")}
    return [l.strip() for l in expected.split("\n") if l.strip() and l.strip() not in have]


def similarity(a: str, b: str) -> float:
    """How alike two texts are, 0 to 1, line by line (difflib on lines: fast on long pages)."""
    import difflib
    return difflib.SequenceMatcher(None, a.split("\n"), b.split("\n"), autojunk=False).ratio()


ID_OR_NUMBER = re.compile(r"(?<![\w-])(?:[A-Z]{1,6}-[A-Z]?\d+|\d+(?:[.,]\d+)*%?)(?![\w])")
WORD = re.compile(r"[A-Za-z][\w'-]*")


def _has(term: str, text: str) -> bool:
    return bool(re.search(rf"(?<![\w-]){re.escape(term)}(?![\w])", text))


def _has_number(n: str, text: str) -> bool:
    # A bare number in a summary may stand for an id the source writes in full ("REQ-208, 209 and 249").
    return bool(re.search(rf"(?<![\d.,]){re.escape(n)}(?![\d]|[.,]\d)", text))


def summary_terms_missing(summary: str, source: str) -> list[str]:
    """Ids (REQ-87, D-020) and numbers in a summary that its source does not contain.
    A summary may hold no number its document lacks (the ingest rule; Spark checked this by hand)."""
    out = []
    for t in ID_OR_NUMBER.findall(summary or ""):
        t = t.rstrip(".,")
        found = _has_number(t.rstrip("%"), source) if t[0].isdigit() else _has(t, source)
        if t and not found and t not in out:
            out.append(t)
    return out


def renamed_terms(summary: str, old_source: str, new_source: str) -> list[str]:
    """Words and ids of a reused summary that the old source had and the new one lost: likely renamed or removed
    (Spark scanned reused summaries for renamed terms by hand, 2026-11-18)."""
    out = []
    for t in WORD.findall(summary or "") + ID_OR_NUMBER.findall(summary or ""):
        if t not in out and _has(t, old_source) and not _has(t, new_source):
            out.append(t)
    return out
