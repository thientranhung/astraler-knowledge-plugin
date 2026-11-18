# Project knowledge: conventions

Built from the master template in the `astraler-knowledge` plugin, for any Astraler project. Project-specific
settings are in `knowledge.yaml`. Kept by the `astra-knowledge-keeper` agent; the PM (the project's owner)
approves every change.

This folder is the **authoring half**. It lives in git. The published copy is `prj/<project>/` in
Astraler knowledge (`knowledge.astraler.com`, Cloudflare AI Search); it is built from this folder and
never edited directly.

## Files

| File | Holds | Written by |
|---|---|---|
| `knowledge.yaml` | project, source folders, language, status map | PM, once |
| `index.md` | which sources were read, their whole-file hash, how far | keeper |
| `cards/` | one summary per topic, every line traceable to a source section | keeper drafts, PM approves |
| `decisions.md` | what was decided, by whom, when, why, what was rejected | PM |
| `open.md` | what is not decided yet: who decides, by when, provisional value | PM |
| `answers.md` | the PM's answers to the team | PM |
| `questions.md` | questions the KB could not answer | keeper, from the team's questions |
| `issues.md` | errors and contradictions in the sources | keeper |
| `CHANGELOG.md` | what changed between KB versions | keeper |

## Maturity

Stored as an English code, shown to readers in their language.

| Code | Vietnamese | Meaning |
|---|---|---|
| `draft` | nháp | Still changing |
| `review` | gửi duyệt | Waiting for a decision |
| `final` | chốt | Safe to build on |
| `superseded` | đã thay thế | Replaced by something newer |
| `unknown` | không rõ | Source states no status, or one not in `status_map` |

- A card takes the lowest maturity of its sources.
- A line can be more mature than its card: `[final 2026-11-05 · prd-tong.md §9]`.
- A provisional number is an open point, not a maturity: put it in `open.md` and mark the line `[open O-012]`.
- A line touched by a contradiction carries `[issue I-007]`.

## Card

```yaml
id: coin-and-iap            # = file name
topic: "coin, packs, payment"  # quote any value that contains `:`
status: review
source_status: "..."        # optional, the source's raw status when it is not in status_map
updated: 2026-11-12
sources:                    # one entry per section, never "§2, §5"
  - file: docs/prd.md
    section: "§2"
    hash: "3f1c9a0b77de"    # hash of that section only; always quoted (an all-digit hash is a number to YAML)
```

One idea per line. Lines that hold an open point say so on that line. Cards and ledger cells are
written in English, like everything pushed to the knowledge base (team rule); `knowledge.py check` and `push` refuse
Vietnamese text. People still ask and read answers in Vietnamese.

## Sections and hashes

A section runs from its heading to the next heading of the same or higher level, subsections
included. Numbered headings get `§2`, `§2.1`; others are cited by their text. A section with
subsections also has `§2 (lead)`, its own text before the first subsection. Cite the narrowest
section that holds the fact: cite `Title (lead)` for a document's intro, never the `#` title,
which covers the whole file. Hashes come from
the plugin's `knowledge.py` only, so the keeper and `check` agree. When a section changes, only the
cards and answers that cite it are flagged.

## Ledgers

Each ledger is one table. Ids are permanent: never renumber, never delete a row. Ledgers cite
sources as `path/file.md#§2@3f1c9a0b77de`, several separated by `; `.

- An open point that gets decided keeps its row, with status `decided → D-014`, and a new row
  goes into `decisions.md`.
- An answer whose source section changed becomes `needs review`.
- A decision the source itself records (who decided, and when) is drafted into `decisions.md`
  by the keeper, citing that section. The PM approves it in the diff like any other change.
- `Due` is a date (`2026-11-20`) or `—`. A condition ("before store submission") goes in the
  question, not in `Due`.
- `Asked by` in `questions.md` is the person who asked. A question relayed by another session or
  tool takes the name the relay gives; none given, write `unknown`.
- `Owner` in `issues.md` is the role that can fix the source, usually the source's `owner`.
  It is not necessarily who decides open points (`people.decides` in `knowledge.yaml`).

## Answering

1. Find the card. 2. Answer what it says, with card id, maturity and source. 3. Name any open
point. 4. No card: say "the KB does not have this yet" and add a row to `questions.md`.

## Publishing

`/astra-knowledge-project push` runs `knowledge.py export`, which packs a batch in
`knowledge-outbox/<project>-<date>/` in the project root (not committed) for the knowledge admin to upload to `prj/<project>/` in
Astraler knowledge (cards and ledgers under `prj/<project>/kn/`, source documents under `prj/<project>/src/`).
Every document in it needs a version: sources carry `version:` in their frontmatter,
cards and ledgers take `kb_version`. Sent: cards, `decisions.md`, `open.md`, `answers.md`, `CHANGELOG.md` (entries `## <kb_version> · <date>`; the team's "what changed lately" reads them), every canonical source document, and open
issues as warnings. A source no card cites yet goes out marked as not read, so an answer drawn
from it says its contradictions were not checked. Kept here: translations, `CHANGELOG.md`, anything in `never_ingest`, and the
"asked by" column of `questions.md`.
