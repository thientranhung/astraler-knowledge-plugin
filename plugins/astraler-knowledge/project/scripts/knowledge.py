#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["pyyaml>=6"]
# ///
"""Project knowledge tool: section hashes, init, check and a push plan.

Run it with uv:

    uv run --script knowledge.py sections docs/v3/prd.md
    uv run --script knowledge.py hash docs/v3/prd.md "§2"
    uv run --script knowledge.py init . --project lumo --source docs/v1
    uv run --script knowledge.py check
    uv run --script knowledge.py plan

The folder is `knowledge/` (with `knowledge.yaml`). A project set up before the rename has `kb/`
(with `kb.yaml`); every command reads it the same way, so nothing has to be moved.

The keeper agent and the push script must compute the same hash for the same
section, so the rules live here and nowhere else.

Section rules
-------------
- A heading is an ATX heading (`#` to `######` then a space) outside a fenced
  code block (``` or ~~~). Setext headings are not headings.
- A section runs from its heading line to the line before the next heading of
  the same or a higher level (fewer `#`). Subsections are inside the parent,
  so editing §2.1 changes the hash of §2.1 and of §2, never of §3.
- Section id:
  - heading text that starts with a number (`2.`, `2.1`, `§2`) -> `§2`, `§2.1`;
  - any other heading -> its text, with a trailing `{#anchor}` removed;
  - an id used twice in one file is qualified with its parent id,
    `§2 › Mua coin`; if still not unique, ` (2)`, ` (3)` are appended in
    document order.
- A section with subsections also has `<id> (lead)`: its heading and the text
  before its first subsection. Cite the lead for an intro paragraph; citing a
  top-level `#` title would cover, and be flagged by, every edit in the file.
- Text before the first heading (after the frontmatter) is `_preamble`.
- `_file` is the whole file, frontmatter included. The frontmatter is not part
  of any section, so a status change in the frontmatter changes `_file` only.

Hash
----
The text is normalised before hashing: Unicode NFC (macOS can hand back NFD
Vietnamese), CRLF and CR to LF, trailing whitespace removed from each line,
leading and trailing blank lines removed. Then SHA-256 of the UTF-8 bytes,
first 12 hex characters.

Citations
---------
Cards cite sections in frontmatter (`file`, `section`, `hash`). Ledgers cite
them inline as `path/to/file.md#§2@3f1c9a0b77de`, several separated by `; `.
Paths are relative to the project root, the folder that holds `knowledge/`.
"""
from __future__ import annotations

import argparse
import fnmatch
import hashlib
import json
import os
import re
import shutil
import sys
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path

import yaml

TEMPLATE_DIR = Path(__file__).resolve().parent.parent / "template"

MATURITY = ("draft", "review", "final", "superseded", "unknown")
# Lower rank = less trustworthy. `superseded` is outside the ladder.
RANK = {"unknown": 0, "draft": 1, "review": 2, "final": 3}

HEADING_RE = re.compile(r"^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$")
FENCE_RE = re.compile(r"^[ \t]{0,3}(```+|~~~+)")
NUMBER_RE = re.compile(r"^§?\s*(\d+(?:\.\d+)*)\.?(?=\s|$)")
ANCHOR_RE = re.compile(r"\s*\{#[^}]*\}\s*$")
CITE_RE = re.compile(r"([^\s;#`]+\.md)#(.+?)@([0-9a-f]{12})")
BRACKET_RE = re.compile(r"\[([^\]\n]+)\](?!\()")
LEGACY_LABELS = {"chốt", "tạm", "nháp", "gửi duyệt", "gửi"}
OPEN_REF_RE = re.compile(r"\bO-\d{3,}\b")
ISSUE_MARK_RE = re.compile(r"\[issue (I-\d{3,})\]")
DEC_REF_RE = re.compile(r"\bD-\d{3,}\b")
ANS_REF_RE = re.compile(r"\bA-\d{3,}\b")


# ------------------------------------------------------------------ language
# Team rule (2026-11-12): everything chunked and pushed to Cloudflare is English. People still ask
# and get answers in Vietnamese; the model translates the question before searching.
VI_RE = re.compile(r"[ăâđêôơưĂÂĐÊÔƠƯ\u1ea0-\u1ef9]")
LETTER_RE = re.compile(r"[^\W\d_]")


def looks_vietnamese(text: str) -> bool:
    """True when Vietnamese-only letters are more than 2% of the letters (code, ids and names don't count)."""
    text = unicodedata.normalize("NFC", text)
    letters = len(LETTER_RE.findall(text))
    return letters > 40 and len(VI_RE.findall(text)) / letters > 0.02


def not_english(cfg: "Config") -> list[str]:
    """Paths a push would send that are not in English, when knowledge.yaml says canonical_lang: en."""
    if str(cfg.data.get("canonical_lang", "en")).lower() != "en":
        return []
    return [d["path"] for d in documents(cfg) if looks_vietnamese(d["content"])]


# ------------------------------------------------------------------ hashing
def normalise(text: str) -> str:
    text = unicodedata.normalize("NFC", text).replace("\r\n", "\n").replace("\r", "\n")
    lines = [l.rstrip() for l in text.split("\n")]
    while lines and not lines[0]:
        lines.pop(0)
    while lines and not lines[-1]:
        lines.pop()
    return "\n".join(lines)


def short_hash(text: str) -> str:
    return hashlib.sha256(normalise(text).encode("utf-8")).hexdigest()[:12]


@dataclass
class Section:
    id: str
    level: int
    title: str
    start: int  # 0-based line index of the heading
    end: int  # exclusive
    hash: str = ""
    parent: str | None = None


@dataclass
class Doc:
    path: Path
    frontmatter: dict = field(default_factory=dict)
    sections: dict[str, Section] = field(default_factory=dict)
    file_hash: str = ""


def split_frontmatter(text: str) -> tuple[dict, list[str], int]:
    """Return (frontmatter, body lines, number of lines the frontmatter took)."""
    lines = unicodedata.normalize("NFC", text).replace("\r\n", "\n").replace("\r", "\n").split("\n")
    if lines and lines[0].strip() == "---":
        for i in range(1, len(lines)):
            if lines[i].strip() in ("---", "..."):
                try:
                    fm = yaml.safe_load("\n".join(lines[1:i])) or {}
                except yaml.YAMLError:
                    fm = {}
                return (fm if isinstance(fm, dict) else {}), lines[i + 1:], i + 1
    return {}, lines, 0


def frontmatter_error(text: str) -> str | None:
    lines = unicodedata.normalize("NFC", text).replace("\r\n", "\n").split("\n")
    if not lines or lines[0].strip() != "---":
        return "no frontmatter"
    for i in range(1, len(lines)):
        if lines[i].strip() in ("---", "..."):
            try:
                fm = yaml.safe_load("\n".join(lines[1:i]))
            except yaml.YAMLError as e:
                return f"frontmatter is not valid YAML ({str(e).splitlines()[0]}); quote values that contain `:`"
            return None if isinstance(fm, dict) else "frontmatter is not a mapping"
    return "frontmatter has no closing ---"


def base_id(title: str) -> str:
    title = ANCHOR_RE.sub("", title).strip()
    m = NUMBER_RE.match(title)
    return f"§{m.group(1)}" if m else title


def parse_doc(path: Path) -> Doc:
    raw = path.read_text(encoding="utf-8")
    fm, body, _ = split_frontmatter(raw)
    doc = Doc(path=path, frontmatter=fm, file_hash=short_hash(raw))

    heads: list[tuple[int, int, str]] = []  # (line, level, title)
    fence: str | None = None
    for i, line in enumerate(body):
        f = FENCE_RE.match(line)
        if f:
            mark = f.group(1)[0] * 3
            if fence is None:
                fence = mark
            elif mark == fence:
                fence = None
            continue
        if fence:
            continue
        h = HEADING_RE.match(line)
        if h:
            heads.append((i, len(h.group(1)), h.group(2)))

    first = heads[0][0] if heads else len(body)
    pre = "\n".join(body[:first])
    if normalise(pre):
        doc.sections["_preamble"] = Section("_preamble", 0, "", 0, first, short_hash(pre))

    built: list[Section] = []
    stack: list[Section] = []
    for n, (line, level, title) in enumerate(heads):
        end = len(body)
        for line2, level2, _ in heads[n + 1:]:
            if level2 <= level:
                end = line2
                break
        while stack and stack[-1].level >= level:
            stack.pop()
        sec = Section(base_id(title), level, ANCHOR_RE.sub("", title).strip(), line, end,
                      short_hash("\n".join(body[line:end])), stack[-1].id if stack else None)
        built.append(sec)
        stack.append(sec)
        nxt = heads[n + 1] if n + 1 < len(heads) else None
        if nxt and nxt[1] > level:  # has subsections: also expose the text before the first one
            built.append(Section(sec.id + " (lead)", level, sec.title, line, nxt[0],
                                 short_hash("\n".join(body[line:nxt[0]])), sec.parent))

    counts: dict[str, int] = {}
    for s in built:
        counts[s.id] = counts.get(s.id, 0) + 1
    for s in built:
        if counts[s.id] > 1 and s.parent:
            s.id = f"{s.parent} › {s.id}"
    for a, b in zip(built, built[1:]):  # keep "X (lead)" in step with X after qualification
        if b.id.endswith(" (lead)") and b.start == a.start:
            b.id = a.id + " (lead)"
    seen: dict[str, int] = {}
    for s in built:
        k = seen.get(s.id, 0) + 1
        seen[s.id] = k
        if k > 1:
            s.id = f"{s.id} ({k})"
        doc.sections[s.id] = s
    return doc


def section_hash(doc: Doc, section: str | None) -> str | None:
    if not section or section == "_file":
        return doc.file_hash
    s = doc.sections.get(section)
    return s.hash if s else None


# ------------------------------------------------------------------ config
@dataclass
class Config:
    root: Path
    kb: Path
    data: dict

    @property
    def status_map(self) -> dict[str, str]:
        return {str(k).strip().lower(): v for k, v in (self.data.get("status_map") or {}).items()}

    def maturity_of(self, doc: Doc) -> str:
        raw = doc.frontmatter.get("status")
        if raw is None:
            return "unknown"
        return self.status_map.get(str(raw).strip().lower(), "unknown")

    def source_files(self) -> list[Path]:
        out: list[Path] = []
        for src in self.data.get("sources") or []:
            base = self.root / src["path"]
            excl = src.get("exclude") or []
            tr = [self.root / t["path"] for t in self.data.get("translations") or []]
            for f in sorted(base.rglob("*.md")):
                rel = f.relative_to(base)
                if any(fnmatch.fnmatch(part, pat) for part in rel.parts for pat in excl):
                    continue
                if any(t in f.parents for t in tr):
                    continue
                out.append(f)
        return out


DIR_NAMES = ("knowledge", "kb")          # current name first; `kb` is the name before 2026-11-13
CFG_NAMES = ("knowledge.yaml", "kb.yaml")


def find_dir(root: Path) -> Path:
    """The project's knowledge folder under `root`: `knowledge/`, else the legacy `kb/`."""
    for n in DIR_NAMES:
        if (root / n).is_dir():
            return root / n
    return root / DIR_NAMES[0]


def cfg_file(kb_dir: Path) -> Path:
    for n in CFG_NAMES:
        if (kb_dir / n).is_file():
            return kb_dir / n
    return kb_dir / CFG_NAMES[0]


def load_config(kb_dir: Path, required: bool = True) -> Config:
    """`required=False` lets `check` report on a folder that predates the template.
    `kb_dir` may also be the project root: the knowledge folder under it is used."""
    kb_dir = kb_dir.resolve()
    if kb_dir.name not in DIR_NAMES and any((kb_dir / n).is_dir() for n in DIR_NAMES):
        kb_dir = find_dir(kb_dir)
    if not kb_dir.is_dir():
        sys.exit(f"knowledge: {kb_dir} is not a folder.")
    cfg = cfg_file(kb_dir)
    if not cfg.is_file():
        if required:
            sys.exit(f"knowledge: no knowledge.yaml in {kb_dir}. Run `init` (or `init --force` on an existing folder).")
        return Config(root=kb_dir.parent, kb=kb_dir, data={"_missing": True})
    data = yaml.safe_load(cfg.read_text(encoding="utf-8")) or {}
    return Config(root=kb_dir.parent, kb=kb_dir, data=data)


# ------------------------------------------------------------------ ledgers
LEDGERS = {
    "open.md": ("O", {"open", "dropped"}, "decided"),
    "decisions.md": ("D", None, None),
    "answers.md": ("A", {"current", "needs review", "superseded"}, None),
    "questions.md": ("Q", {"open", "ingested", "dropped"}, "answered"),
    "issues.md": ("I", {"open", "fixed", "accepted"}, None),
}


def split_row(line: str) -> list[str]:
    cells, cur, esc = [], "", False
    for ch in line.strip().strip("|"):
        if esc:
            cur += ch
            esc = False
        elif ch == "\\":
            cur += ch
            esc = True
        elif ch == "|":
            cells.append(cur.strip())
            cur = ""
        else:
            cur += ch
    cells.append(cur.strip())
    return cells


def read_ledger(path: Path) -> tuple[list[str], list[dict]]:
    header: list[str] = []
    rows: list[dict] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.lstrip().startswith("|"):
            continue
        cells = split_row(line)
        if not header:
            header = [c.lower() for c in cells]
            continue
        if all(re.fullmatch(r":?-{3,}:?", c) for c in cells):
            continue
        rows.append(dict(zip(header, cells)))
    return header, rows


# ------------------------------------------------------------------ check
@dataclass
class Report:
    errors: list[str] = field(default_factory=list)
    stale: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)


def check(cfg: Config) -> Report:
    r = Report()
    docs: dict[str, Doc] = {}
    if cfg.data.get("_missing"):
        r.errors.append(f"{cfg.kb.name}/{'kb.yaml' if cfg.kb.name == 'kb' else CFG_NAMES[0]}: missing. This folder predates the master template; "
                        "`init --force` adds knowledge.yaml and the missing ledgers without touching anything else")
    for old, new in (("gaps.md", "questions.md"),):
        if (cfg.kb / old).is_file():
            r.warnings.append(f"{cfg.kb.name}/{old}: replaced by {new} in the template; move its rows there")

    def doc(rel: str) -> Doc | None:
        if rel not in docs:
            p = cfg.root / rel
            if not p.is_file():
                return None
            docs[rel] = parse_doc(p)
        return docs[rel]

    def cite(where: str, rel: str, sec: str | None, h: str | None) -> Doc | None:
        d = doc(rel)
        if d is None:
            r.errors.append(f"{where}: source `{rel}` does not exist")
            return None
        cur = section_hash(d, sec)
        if cur is None:
            r.stale.append(f"{where}: `{rel}` has no section `{sec}` any more (renamed or removed)")
        elif h and cur != h:
            r.stale.append(f"{where}: `{rel}#{sec or '_file'}` changed ({h} -> {cur})")
        elif not h:
            r.errors.append(f"{where}: citation of `{rel}#{sec}` has no hash")
        return d

    # Ledgers first: cards refer to their ids.
    ids: dict[str, set[str]] = {}
    for name, (prefix, statuses, linked) in LEDGERS.items():
        p = cfg.kb / name
        ids[prefix] = set()
        if not p.is_file():
            r.errors.append(f"{cfg.kb.name}/{name}: missing")
            continue
        header, rows = read_ledger(p)
        if "id" not in header:
            r.errors.append(f"{cfg.kb.name}/{name}: table has no `ID` column")
            continue
        last = 0
        for row in rows:
            rid = row.get("id", "")
            m = re.fullmatch(rf"{prefix}-(\d{{3,}})", rid)
            if not m:
                r.errors.append(f"{cfg.kb.name}/{name}: bad id `{rid}` (expected {prefix}-001)")
                continue
            if rid in ids[prefix]:
                r.errors.append(f"{cfg.kb.name}/{name}: id {rid} used twice")
            ids[prefix].add(rid)
            if int(m.group(1)) <= last:
                r.warnings.append(f"{cfg.kb.name}/{name}: {rid} is out of order (ids are never renumbered; add new rows at the end)")
            last = max(last, int(m.group(1)))
            if statuses is not None:
                st = row.get("status", "").strip()
                ok = st in statuses or (linked and re.fullmatch(rf"{linked}\s*(→|->)\s*[A-Z]-\d{{3,}}", st))
                if not ok:
                    allowed = sorted(statuses) + ([f"{linked} → X-000"] if linked else [])
                    r.errors.append(f"{cfg.kb.name}/{name}: {rid} has status `{st}`; allowed: {', '.join(allowed)}")
            for rel, sec, h in CITE_RE.findall(row.get("sources", "")):
                cite(f"{cfg.kb.name}/{name} {rid}", rel, sec, h)
            if name == "answers.md" and row.get("status") == "current":
                for rel, sec, h in CITE_RE.findall(row.get("sources", "")):
                    d = doc(rel)
                    if d and section_hash(d, sec) not in (h, None):
                        r.stale.append(f"{cfg.kb.name}/answers.md {rid}: set status to `needs review`, its source changed")

    for prefix, rx, ledger in (("O", OPEN_REF_RE, "open.md"), ("D", DEC_REF_RE, "decisions.md"), ("A", ANS_REF_RE, "answers.md")):
        for name in LEDGERS:
            p = cfg.kb / name
            if p.is_file():
                for ref in set(rx.findall(p.read_text(encoding="utf-8"))) - ids.get(prefix, set()):
                    r.errors.append(f"{cfg.kb.name}/{name}: refers to {ref}, which is not in {ledger}")

    # Cards.
    card_ids: set[str] = set()
    cited: set[str] = set()
    for card in sorted((cfg.kb / "cards").glob("*.md")):
        where = f"{cfg.kb.name}/cards/{card.name}"
        ctext = card.read_text(encoding="utf-8")
        err = frontmatter_error(ctext)
        if err:
            r.errors.append(f"{where}: {err}")
            continue
        fm, body, _ = split_frontmatter(ctext)
        for key in ("id", "topic", "status", "updated", "sources"):
            if key not in fm:
                r.errors.append(f"{where}: frontmatter has no `{key}`")
        cid = fm.get("id")
        if cid and cid != card.stem:
            r.errors.append(f"{where}: id `{cid}` != file name `{card.stem}`")
        if cid in card_ids:
            r.errors.append(f"{where}: id `{cid}` used twice")
        card_ids.add(cid)
        status = fm.get("status")
        if status not in MATURITY:
            r.errors.append(f"{where}: status `{status}`; allowed: {', '.join(MATURITY)}")
        for key in ("kb_version", "origin"):
            if key in fm:
                r.warnings.append(f"{where}: `{key}` is no longer a card field (the version lives in knowledge.yaml)")
        lowest = None
        for i, s in enumerate(fm.get("sources") or []):
            if not isinstance(s, dict) or "file" not in s:
                r.errors.append(f"{where}: sources[{i}] needs `file`, `section`, `hash`")
                continue
            sec = s.get("section")
            if isinstance(sec, str) and ("," in sec and sec.count("§") > 1):
                r.errors.append(f"{where}: sources[{i}] cites `{sec}`; give each section its own entry")
                continue
            d = cite(where, s["file"], sec, s.get("hash"))
            cited.add(s["file"])
            if d is not None:
                m = cfg.maturity_of(d)
                lowest = m if lowest is None or RANK.get(m, 0) < RANK.get(lowest, 0) else lowest
        if status in RANK and lowest is not None and RANK[status] > RANK.get(lowest, 0):
            r.warnings.append(f"{where}: status `{status}` is above its least mature source (`{lowest}`); "
                              "mark the lines that are more mature with [final …] instead")
        text = "\n".join(body)
        for ref in set(OPEN_REF_RE.findall(text)) - ids.get("O", set()):
            r.errors.append(f"{where}: refers to {ref}, which is not in open.md")
        for ref in set(ISSUE_MARK_RE.findall(text)) - ids.get("I", set()):
            r.errors.append(f"{where}: refers to {ref}, which is not in issues.md")
        legacy = LEGACY_LABELS | set(cfg.status_map)
        for inner in BRACKET_RE.findall(text):
            low = inner.strip().lower()
            head = low.split()[0] if low.split() else ""
            if head in MATURITY or head in ("open", "issue"):
                continue
            if any(low == l or low.startswith(l + " ") for l in legacy):
                r.errors.append(f"{where}: line marker `[{inner}]` uses a label; use a code "
                                f"({', '.join(MATURITY)}) or `[open O-…]`")

    # Index: whole-file hashes record what was read.
    idx = cfg.kb / "index.md"
    if idx.is_file():
        _, rows = read_ledger(idx)
        for row in rows:
            rel, h = row.get("file", "").strip("` "), row.get("file hash", "").strip("` ")
            if rel and h and re.fullmatch(r"[0-9a-f]{12}", h):
                d = doc(rel)
                if d is None:
                    r.errors.append(f"{cfg.kb.name}/index.md: `{rel}` does not exist")
                elif d.file_hash != h:
                    r.stale.append(f"{cfg.kb.name}/index.md: `{rel}` changed since it was read ({h} -> {d.file_hash})")

    if not cfg.data.get("_missing"):
        for path in not_english(cfg):
            r.errors.append(f"{path}: not in English. Everything pushed to the KB is English; write an "
                            "English version (the Vietnamese one can stay as a translation, never pushed)")
    for f in cfg.source_files():
        rel = f.relative_to(cfg.root).as_posix()
        if rel not in cited:
            r.warnings.append(f"source `{rel}` is not cited by any card")
    return r


# ------------------------------------------------------------------ plan
PUBLISH_LEDGERS = ("decisions.md", "open.md", "answers.md")


def plan(cfg: Config) -> list[dict]:
    """What a push would send, without contacting the Worker."""
    units: list[dict] = []
    for card in sorted((cfg.kb / "cards").glob("*.md")):
        fm, _, _ = split_frontmatter(card.read_text(encoding="utf-8"))
        units.append({"kind": "card", "path": card.relative_to(cfg.root).as_posix(),
                      "status": fm.get("status"), "hash": short_hash(card.read_text(encoding="utf-8"))})
    for name in PUBLISH_LEDGERS:
        p = cfg.kb / name
        if p.is_file():
            units.append({"kind": "ledger", "path": p.relative_to(cfg.root).as_posix(),
                          "hash": short_hash(p.read_text(encoding="utf-8"))})
    _, issues = read_ledger(cfg.kb / "issues.md") if (cfg.kb / "issues.md").is_file() else ([], [])
    for row in issues:
        if row.get("status") == "open":
            units.append({"kind": "warning", "id": row.get("id"), "text": row.get("problem")})
    # Every canonical source goes out (decided 2026-11-12). One no card cites yet
    # is marked `read: false`, so an answer drawn from it can say it was not checked.
    cited: set[str] = set()
    for card in (cfg.kb / "cards").glob("*.md"):
        fm, _, _ = split_frontmatter(card.read_text(encoding="utf-8"))
        cited |= {s.get("file") for s in fm.get("sources") or [] if isinstance(s, dict)}
    for f in cfg.source_files():
        d = parse_doc(f)
        rel = f.relative_to(cfg.root).as_posix()
        units.append({"kind": "source", "path": rel, "read": rel in cited,
                      "status": cfg.maturity_of(d), "sections": len(d.sections), "hash": d.file_hash})
    return units


# ------------------------------------------------------------------ publish
# Legacy: only for a project that still has its own Worker (`publish.url` in the config, e.g. Lumo staging).
# Each such project has its own Worker, so routes carry no project prefix. The contract was written in the
# astra-mobile-method repo, where this script was first built (design history there, kb-api-v3).
LEDGER_MATURITY = {"decisions.md": "final", "answers.md": "final", "open.md": "review"}
MCP_CHANNEL_RE = re.compile(r"^MCP #(\d+)$", re.I)


def documents(cfg: Config) -> list[dict]:
    """Everything a push sends, with the content and the knowledge.py hash the Worker stores."""
    docs: list[dict] = []
    for u in plan(cfg):
        if u["kind"] == "warning":
            continue
        text = (cfg.root / u["path"]).read_text(encoding="utf-8")
        maturity = (u.get("status") if u["kind"] in ("card", "source")
                    else LEDGER_MATURITY.get(Path(u["path"]).name, "unknown"))
        d = {"path": u["path"], "kind": u["kind"], "maturity": maturity if maturity in MATURITY else "unknown",
             "content": text, "file_hash": short_hash(text)}
        if u["kind"] == "source":
            d["read"] = u["read"]
        docs.append(d)
    changelog = cfg.kb / "CHANGELOG.md"
    if changelog.is_file():  # the PM's own account of what changed (a legacy project Worker serves it as recent changes)
        text = changelog.read_text(encoding="utf-8")
        docs.append({"path": f"{cfg.kb.name}/CHANGELOG.md", "kind": "changelog", "maturity": "final",
                     "content": text, "file_hash": short_hash(text)})
    issues = cfg.kb / "issues.md"
    if issues.is_file():  # only open issues travel, as one warning document
        lines = issues.read_text(encoding="utf-8").splitlines()
        header = [l for l in lines if l.lstrip().startswith("|")][:2]
        _, rows = read_ledger(issues)
        open_rows = [l for l in lines if l.lstrip().startswith("|") and
                     split_row(l)[0] in {r.get("id") for r in rows if r.get("status") == "open"}]
        if open_rows:
            text = "# Open issues\n\n" + "\n".join(header + open_rows) + "\n"
            docs.append({"path": f"{cfg.kb.name}/issues.md", "kind": "warning", "maturity": "unknown",
                         "content": text, "file_hash": short_hash(text)})
    return docs


# ------------------------------------------------------------------ export (Astraler knowledge)
# Since 2026-11-13 a project's knowledge goes to Astraler knowledge (Cloudflare AI Search, instance
# kb-mobile, folder prj/<project>/), uploaded by the knowledge admin from the admin's data folder with
# /astraler-knowledge-ingest. `export` packs what a push would send into a batch the admin can prepare:
# files/<path> plus manifest.csv in the columns of the data folder's manifest.template.csv.
# The only key rule here: cards and ledgers go to prj/<project>/kn/…, source documents to prj/<project>/src/….
# Any finer tree under prj/<project>/ is the admin's (slugs.yaml) or a domain plugin's, not this script's.
MANIFEST_COLS = ["file_goc", "key", "tieu_de", "loai", "version", "is_latest", "status", "platform", "doc_date",
                 "ngon_ngu", "nguon", "owner", "ngay_review", "tom_tat", "thay_cho", "loai_bo", "hoi_lai", "ghi_chu"]
KIND_LABEL = {"card": "Card", "ledger": "Ledger", "source": "Tài liệu", "changelog": "Changelog", "warning": "Cảnh báo"}


def key_slug(part: str) -> str:
    import unicodedata
    stem, dot, ext = part.rpartition(".") if part.endswith(".md") else (part, "", "")
    s = unicodedata.normalize("NFKD", stem.replace("đ", "d").replace("Đ", "D"))
    s = re.sub(r"[^a-z0-9]+", "-", "".join(c for c in s if not unicodedata.combining(c)).lower()).strip("-")
    return (s or "x") + (".md" if dot else "")


def export(cfg: Config, out: Path, batch: str, today: str) -> list[dict]:
    """Write out/files/<path> and out/manifest.csv. Returns the manifest rows."""
    import csv
    project = cfg.data.get("project") or cfg.root.name
    kb_version = str(cfg.data.get("kb_version") or "")
    lang = str(cfg.data.get("canonical_lang") or "en")
    rows = []
    for d in documents(cfg):
        path = d["path"]
        dst = out / "files" / path
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_text(d["content"], encoding="utf-8")
        fm, _, _ = split_frontmatter(d["content"])
        parts = Path(path).parts
        if d["kind"] == "source":
            key = "/".join(["prj", project, "src", *[key_slug(x) for x in parts]])
            note = "tài liệu nguồn: nếu slugs.yaml của kho có cây thư mục cho dự án thì xếp lại theo đó"
            if d.get("read") is False:
                note += "; chưa card nào đọc"
        else:
            key = "/".join(["prj", project, "kn", *[key_slug(x) for x in parts[1:]]])
            note = ""
        version = str(fm.get("version") or (kb_version if d["kind"] != "source" else ""))
        title = next((l[2:].strip() for l in d["content"].splitlines() if l.startswith("# ")), Path(path).stem)
        rows.append({
            "file_goc": f"ai-search/sources/{batch}/files/{path}", "key": key, "tieu_de": title,
            "loai": KIND_LABEL.get(d["kind"], d["kind"]), "version": version, "is_latest": "true",
            "status": d["maturity"] if d["maturity"] != "unknown" else "", "platform": str(fm.get("platform") or "both"),
            "doc_date": str(fm.get("updated") or fm.get("date") or today), "ngon_ngu": lang,
            "nguon": f"{project}: {path}", "owner": str(fm.get("owner") or ""), "ngay_review": "", "tom_tat": "",
            "thay_cho": "", "loai_bo": "", "hoi_lai": "" if version else "thiếu version", "ghi_chu": note,
        })
    with open(out / "manifest.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, fieldnames=MANIFEST_COLS)
        w.writeheader()
        w.writerows(rows)
    return rows


class Remote:
    """The project KB Worker's write routes. `token` comes from env or the macOS Keychain, never from git."""

    def __init__(self, url: str, project: str, token: str):
        self.base, self.project, self.token = url.rstrip("/"), project, token

    def call(self, method: str, path: str, body: dict | None = None):
        import urllib.request
        req = urllib.request.Request(f"{self.base}{path}", method=method,
                                     data=json.dumps(body).encode() if body is not None else None,
                                     headers={"Authorization": f"Bearer {self.token}",
                                              "Content-Type": "application/json",
                                              # Cloudflare refuses urllib's default "Python-urllib/x" (error 1010).
                                              "User-Agent": "astra-knowledge.py/1"})
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:  # type: ignore[attr-defined]
            sys.exit(f"knowledge: {method} {self.base}{path} -> {e.code} {e.read()[:300].decode(errors='replace')}")


def project_token(project: str) -> str:
    """The PM's write token: env, else Keychain `astra-<project>-knowledge-token` (the name before
    2026-11-13, `astraler-kb-<project>-token`, still works)."""
    tok = os.environ.get("KNOWLEDGE_PROJECT_TOKEN") or os.environ.get("KB_PROJECT_TOKEN")
    if tok:
        return tok
    import subprocess
    for service in (f"astra-{project}-knowledge-token", f"astraler-kb-{project}-token"):
        r = subprocess.run(["security", "find-generic-password", "-s", service, "-w"],
                           capture_output=True, text=True)
        if r.returncode == 0:
            return r.stdout.strip()
    sys.exit(f"knowledge: no write token for project `{project}`. Ask the Tech lead for one and store it with\n"
             f"  security add-generic-password -s astra-{project}-knowledge-token -a $USER -w")


def remote_for(cfg: Config, token: str | None = None) -> Remote:
    url = (cfg.data.get("publish") or {}).get("url")
    if not url:
        sys.exit("knowledge: knowledge.yaml has no `publish.url` (the project knowledge base, https://<slug>.knowledge.astraler.com).")
    project = cfg.data.get("project")
    return Remote(url, project, token or project_token(project))


def push(cfg: Config, remote: Remote, send: bool) -> dict:
    bad = not_english(cfg)
    if bad:
        sys.exit("knowledge: not pushing, these are not in English:\n  " + "\n  ".join(bad))
    local = {d["path"]: d for d in documents(cfg)}
    indexed = {d["path"]: d.get("file_hash") for d in remote.call("GET", "/docs") or []}
    to_push = [d for p, d in local.items() if indexed.get(p) != d["file_hash"]]
    to_delete = sorted(set(indexed) - set(local))
    closes = []
    qfile = cfg.kb / "questions.md"
    if qfile.is_file():
        for row in read_ledger(qfile)[1]:
            m = MCP_CHANNEL_RE.match(row.get("channel", "").strip())
            st = row.get("status", "").strip()
            ans = re.search(r"A-\d{3,}", st)
            if m and (ans or st == "dropped"):
                closes.append({"id": int(m.group(1)), "status": "answered" if ans else "dropped",
                               "answer_ref": ans.group(0) if ans else None})
    if send:
        for d in to_push:
            remote.call("POST", "/ingest-doc", {k: v for k, v in d.items()})
        for path in to_delete:
            remote.call("POST", "/delete-doc", {"path": path})
        for c in closes:
            remote.call("POST", f"/questions/{c['id']}", {"status": c["status"], "answer_ref": c["answer_ref"]})
    return {"push": [d["path"] for d in to_push], "delete": to_delete,
            "unchanged": len(local) - len(to_push), "close_questions": [c["id"] for c in closes]}


def pull_questions(cfg: Config, remote: Remote) -> list[str]:
    """Append the team's open questions to questions.md, once each (channel `MCP #<id>`)."""
    qfile = cfg.kb / "questions.md"
    header, rows = read_ledger(qfile)
    seen = {MCP_CHANNEL_RE.match(r.get("channel", "").strip()).group(1)
            for r in rows if MCP_CHANNEL_RE.match(r.get("channel", "").strip())}
    nums = [int(m.group(1)) for r in rows if (m := re.fullmatch(r"Q-(\d+)", r.get("id", "")))]
    nxt = max(nums, default=0) + 1
    added = []
    lines = []
    for q in remote.call("GET", "/questions?status=open") or []:
        if str(q["id"]) in seen:
            continue
        cell = lambda s: str(s or "").replace("|", "\\|").replace("\n", " ")
        qid = f"Q-{nxt:03d}"
        nxt += 1
        lines.append(f"| {qid} | {cell(q.get('created_at', ''))[:10]} | {cell(q.get('asked_by'))} | MCP #{q['id']} | "
                     f"{cell(q.get('question'))} | asked through the team KB | open |")
        added.append(qid)
    if lines:
        text = qfile.read_text(encoding="utf-8")
        qfile.write_text(text.rstrip("\n") + "\n" + "\n".join(lines) + "\n", encoding="utf-8")
    return added


# ------------------------------------------------------------------ suggest
LANG_CODES = {"en", "vi", "ja", "ko", "zh", "fr", "de", "es", "th", "id", "pt", "ru"}
NON_DOC_DIRS = {"prototype", "img", "images", "assets", "build", "dist", "node_modules", "archive", "archived"}


def suggest(cfg: Config) -> dict:
    """What knowledge.yaml probably needs: folders and files to exclude, translation folders."""
    canon = cfg.data.get("canonical_lang")
    out: dict = {"exclude": {}, "translations": []}
    for src in cfg.data.get("sources") or []:
        base = cfg.root / src["path"]
        if not base.is_dir():
            continue
        ex: list[str] = []
        for d in sorted(p for p in base.iterdir() if p.is_dir()):
            if d.name in LANG_CODES and d.name != canon:
                out["translations"].append({"lang": d.name, "path": d.relative_to(cfg.root).as_posix()})
            elif d.name in NON_DOC_DIRS:
                ex.append(d.name)
            elif not any(split_frontmatter(f.read_text(encoding="utf-8"))[0].get("status")
                         for f in d.rglob("*.md")):
                ex.append(d.name)  # no document with a status: assets, diagrams, notes
        old = [f for f in sorted(base.glob("*.md"))
               if cfg.maturity_of(parse_doc(f)) == "superseded"]
        groups: dict[str, list[str]] = {}
        for f in old:
            groups.setdefault(f.stem.split("-")[0] + "-" if "-" in f.stem else f.name, []).append(f.name)
        for key, names in groups.items():
            if len(names) > 1 and key.endswith("-"):
                common = os.path.commonprefix([n[:-3] for n in names])
                ex.append(common[:common.rfind("-") + 1] + "*")
            else:
                ex.extend(names)
        if ex:
            out["exclude"][src["path"]] = ex
    return out


# ------------------------------------------------------------------ init
def init(root: Path, project: str, sources: list[str], lang: str, force: bool) -> Path:
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", project):
        sys.exit("knowledge: project slug is lower-case letters, digits and dashes")
    kb = find_dir(root)
    if kb.exists() and not force:
        sys.exit(f"knowledge: {kb} already exists. Nothing written. Compare it with the template by hand, "
                 "or pass --force to add only the files that are missing.")
    kb.mkdir(parents=True, exist_ok=True)
    for src in TEMPLATE_DIR.rglob("*"):
        rel = src.relative_to(TEMPLATE_DIR)
        dst = kb / rel
        if src.is_dir():
            dst.mkdir(exist_ok=True)
        elif not dst.exists():
            text = src.read_text(encoding="utf-8")
            import datetime
            text = (text.replace("{{project}}", project).replace("{{lang}}", lang)
                    .replace("{{date}}", datetime.date.today().isoformat()))
            if kb.name == "kb" and rel.name == "knowledge.yaml":
                dst = kb / "kb.yaml"          # legacy folder keeps its config name
                if dst.exists():
                    continue
            if rel.name == "knowledge.yaml":
                block = "\n".join(f"  - path: {s}\n    exclude: []" for s in sources)
                text = text.replace("{{sources}}", block)
            dst.write_text(text, encoding="utf-8")
    return kb


# ------------------------------------------------------------------ cli
def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="knowledge.py", description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("sections", help="list a file's sections and their hashes")
    p.add_argument("file")
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("hash", help="print one section's hash (`_file` for the whole file)")
    p.add_argument("file")
    p.add_argument("section")
    p = sub.add_parser("init", help="create knowledge/ from the master template")
    p.add_argument("root", help="project root (the folder that will hold knowledge/)")
    p.add_argument("--project", required=True)
    p.add_argument("--source", action="append", default=[], help="source folder, relative to root (repeatable)")
    p.add_argument("--lang", default="en", help="canonical language; the team rule is en (default)")
    p.add_argument("--force", action="store_true", help="the folder exists: add only missing files, change nothing else")
    p.add_argument("--publish-url", help="only for a project that still has its own project Worker (e.g. Lumo staging); default: none, the project goes to Astraler knowledge via `export`")
    p = sub.add_parser("check", help="lint knowledge/ and list citations whose source changed")
    p.add_argument("kb", nargs="?", default=".", help="the knowledge folder, or the project root (default: .)")
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("plan", help="what a push would send (dry run, sends nothing)")
    p.add_argument("kb", nargs="?", default=".", help="the knowledge folder, or the project root (default: .)")
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("push", help="publish changed parts to the project knowledge base")
    p.add_argument("kb", nargs="?", default=".", help="the knowledge folder, or the project root (default: .)")
    p.add_argument("--yes", action="store_true", help="really send; without it, compare with the Worker and stop")
    p = sub.add_parser("export", help="pack what a push would send into a batch for Astraler knowledge (AI Search)")
    p.add_argument("kb", nargs="?", default=".", help="the knowledge folder, or the project root (default: .)")
    p.add_argument("--out", help="output folder (default: knowledge-outbox/<batch> in the project root, outside knowledge/)")
    p.add_argument("--batch", help="batch name (default: <project>-<YYYYMMDD>)")
    p = sub.add_parser("pull-questions", help="append the team's open questions to questions.md")
    p.add_argument("kb", nargs="?", default=".", help="the knowledge folder, or the project root (default: .)")
    a = ap.parse_args(argv)

    if a.cmd == "sections":
        d = parse_doc(Path(a.file))
        rows = [{"id": "_file", "level": None, "line": None, "hash": d.file_hash}] + [
            {"id": s.id, "level": s.level, "line": s.start + 1, "hash": s.hash} for s in d.sections.values()]
        if a.json:
            print(json.dumps({"status": d.frontmatter.get("status"), "sections": rows}, ensure_ascii=False, indent=2))
        else:
            for row in rows:
                print(f"{row['hash']}  {'  ' * max((row['level'] or 1) - 1, 0)}{row['id']}")
        return 0
    if a.cmd == "hash":
        h = section_hash(parse_doc(Path(a.file)), a.section)
        if h is None:
            print(f"knowledge: no section `{a.section}` in {a.file}", file=sys.stderr)
            return 1
        print(h)
        return 0
    if a.cmd == "export":
        import datetime
        cfg = load_config(Path(a.kb))
        today = datetime.date.today().isoformat()
        batch = a.batch or f"{cfg.data.get('project') or cfg.root.name}-{today.replace('-', '')}"
        out = Path(a.out).resolve() if a.out else cfg.root / "knowledge-outbox" / batch
        rep = check(cfg)
        if rep.errors:
            for e in rep.errors:
                print(f"error: {e}", file=sys.stderr)
            return 1
        rows = export(cfg, out, batch, today)
        missing = [r["file_goc"] for r in rows if r["hoi_lai"]]
        print(f"exported {len(rows)} documents to {out}")
        print(f"admin: copy {out} to <data folder>/sources/{batch}/ and manifest.csv to "
              f"<data folder>/batches/{batch}/manifest.csv (the data folder holds brief.yaml)")
        for m in missing:
            print(f"  no version: {m}")
        return 0
    if a.cmd == "init":
        kb = init(Path(a.root).resolve(), a.project, a.source or ["docs"], a.lang, a.force)
        if a.publish_url:
            y = cfg_file(kb)
            t = y.read_text(encoding="utf-8")
            url = a.publish_url.rstrip("/")
            if re.search(r"(?m)^\s+url:\s*\S+", t):
                t = re.sub(r"(?m)^(\s+url:\s*)\S+", lambda m: m.group(1) + url, t, count=1)
            else:
                t = re.sub(r"(?m)^publish:.*$", lambda m: m.group(0) + f"\n  url: {url}", t, count=1)
            y.write_text(t, encoding="utf-8")
        print(f"created {kb}")
        s = suggest(load_config(kb))
        if s["exclude"] or s["translations"]:
            print(f"\nSuggested for {kb.name}/{cfg_file(kb).name} (check with the PM, nothing was written):")
            for path, ex in s["exclude"].items():
                print(f"  sources[{path}].exclude: [{', '.join(ex)}]")
            for tr in s["translations"]:
                print(f"  translations: - lang: {tr['lang']}  path: {tr['path']}")
        return 0
    cfg = load_config(Path(a.kb), required=(a.cmd != "check"))
    if a.cmd == "check":
        r = check(cfg)
        if a.json:
            print(json.dumps(r.__dict__, ensure_ascii=False, indent=2))
        else:
            for title, items in (("ERRORS", r.errors), ("SOURCE CHANGED", r.stale), ("WARNINGS", r.warnings)):
                if items:
                    print(f"{title} ({len(items)})")
                    for it in items:
                        print(f"  - {it}")
            if not (r.errors or r.stale or r.warnings):
                print("knowledge: clean")
        return 1 if r.errors else 0
    if a.cmd == "plan":
        units = plan(cfg)
        if a.json:
            print(json.dumps(units, ensure_ascii=False, indent=2))
        else:
            for u in units:
                print(f"{u['kind']:8} {u.get('path') or u.get('id')}  {u.get('status') or ''}  {u.get('hash') or u.get('text') or ''}")
            unread = [u["path"] for u in units if u["kind"] == "source" and not u["read"]]
            if unread:
                print(f"\n{len(unread)} source(s) go out unread (no card cites them; contradictions not checked). "
                      "`update` first if that matters.")
            print(f"\n{len(units)} units. Nothing was sent.")
        return 0
    if a.cmd == "push":
        r = push(cfg, remote_for(cfg), send=a.yes)
        print(json.dumps(r, ensure_ascii=False, indent=2))
        if not a.yes:
            print("Not sent. Re-run with --yes after the PM approves.")
        return 0
    if a.cmd == "pull-questions":
        added = pull_questions(cfg, remote_for(cfg))
        print(f"added {', '.join(added)}" if added else "no new questions")
        return 0
    return 2


if __name__ == "__main__":
    sys.exit(main())
