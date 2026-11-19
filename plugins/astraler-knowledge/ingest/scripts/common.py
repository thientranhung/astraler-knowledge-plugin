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
