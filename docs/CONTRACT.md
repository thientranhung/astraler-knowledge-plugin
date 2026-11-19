# What astraler-knowledge reads from a document

> **Status: draft, 2026-11-14.** To be agreed with the `astra-document` plugin, which owns how documents
> are written. This file lists only what the knowledge side needs to read; it does not prescribe a format.

Every document uploaded to Astraler knowledge gets five search metadata fields (AI Search allows five), plus
a key and a header block. Today the admin fills them by hand in a batch manifest. If documents carry them in
frontmatter, the manifest fills itself.

| Needed | AI Search field | Today's manifest column | Rule |
|---|---|---|---|
| Version | `version` (text) | `version` | **Mandatory.** From the source (Confluence page version, the PDF, frontmatter). Missing: ask, never guess |
| Is this the current version | `is_latest` (boolean) | `is_latest` | The previous version is re-uploaded as `<name>@v<n>.md` in the archive folder of the project's layout (`9-arc/` in the mobile SPARK layout) with `false` |
| Status | `status` (text) | `status` | In use today: `draft`, `review`, `final`, `superseded` (`brief.yaml`) |
| Platform | `platform` (text) | `platform` | In use today: `ios`, `android`, `both`, `none` (`brief.yaml`; the export defaults to `both`) |
| Document date | `doc_date` (datetime) | `doc_date` | The document's own date, not the upload time |
| Title | header block | `tieu_de` | |
| Type | header block | `loai` | e.g. PRD, bet, experiment, playbook (list owned by astra-document) |
| Owner | header block | `owner` | a role or a name |
| Summary | header block, part 1 only | `tom_tat` | 2–3 sentences in English, from the document only (the KB is English only, 2026-11-19) |
| Replaces | manifest | `thay_cho` | key of the document this one supersedes |

Version of a docs site page: the site versions its pages as one set, `docsVersion` in `astra-docs.config.json`
at the project root (seen in Spark, 2026-11-16). `knowledge.py export` uses it for a page with no `version:` of
its own; a page's own `version:` still wins. A project without that file sets `source_version` in `knowledge.yaml`.

Limits the writer should know: filters read the first 64 bytes of a string field; keys are ≤ 128 characters,
lower-case ASCII.

## Open questions for astra-document

1. Frontmatter field names: reuse the columns above, or the documents side's own names with a mapping here?
2. The status list and the type list: who owns them, and where is the single copy?
3. ~~Does a docs site page carry its version in frontmatter or in the page footer?~~ Answered from Spark's
   config: `docsVersion` in `astra-docs.config.json`, one version for the set (above). To confirm with
   astra-document: is `docsVersion` the stable name, and is the file always in the project root?
