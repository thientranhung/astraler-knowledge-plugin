---
name: astra-knowledge-ingest
description: Prepare documents and load them into Astraler knowledge (Cloudflare AI Search behind the astra-knowledge Worker, knowledge.astraler.com), then measure search quality. Covers the batch manifest, versions, splitting documents into search-friendly parts, spreadsheets, metadata, upload, pruning, and eval. Use when the knowledge admin adds or updates documents (Confluence or Jira exports, PDFs, markdown, a project's push batch), asks why search returns the wrong section, or changes the AI Search instance. Triggers - "ingest", "nạp tài liệu", "đẩy lên knowledge", "chuẩn bị lô", "AI Search".
argument-hint: "prepare <batch> | upload <batch> | eval | status"
---

# Ingest documents into Astraler knowledge

> **Source.** Built and measured on 2026-11-13 with the knowledge admin, on the first batch (26 company
> playbooks, 41-question eval), in the `astra-mobile-method` repo; the design history and the numbers per
> change are now in this plugin's repo, `docs/history/mot-kho-kien-thuc.md`. Every number below was measured, not assumed; re-measure before changing a rule.
>
> **For the knowledge admin only.** It needs a Cloudflare token for the account that holds the instance.
> Anyone else who asks is pointed to the admin, or to `/astra-knowledge-project push` for their own project.

Reply in the admin's language. Uploading is publishing: the whole team reads it. **Nothing is uploaded,
deleted or reconfigured without the admin's yes.**

## Where things are

| Thing | Where |
|---|---|
| Scripts (this plugin) | `../../ingest/scripts/` from this skill's base directory: `prepare.py`, `confluence.py`, `summaries.py`, `upload.py`, `eval.py`, `eval41.py`, `common.py` |
| Data (the admin's data folder, never the plugin folder) | The folder that holds `brief.yaml` (today `ai-search/` in the `astraler-pm-knowledge-base` repo, which pulls the PM documents; earlier `knowledge/ai-search/` in `astra-mobile-method`): `brief.yaml` (target, 5 metadata fields), `slugs.yaml` (the folder codes used under `prj/<slug>/`), `rules.md`, `manifest.template.csv`, `sources/<batch>/` (originals, not committed), `batches/<batch>/`, `kb-mobile/` (generated key tree), `eval/questions.yaml` |
| Search, for clients | MCP server `astraler-knowledge`, `https://knowledge.astraler.com/mcp` (Worker `astra-knowledge`; its code is in this plugin's repo, `workers/knowledge-gateway/`): `search_knowledge` (with `scope`), `get_section`, `get_document`, `list_documents` |

**One data folder per instance** (2026-11-25): `ai-search/` holds `kb-mobile`, `ai-inside/` holds `kb-inside`
(Astraler's internal Jira and Confluence how-to, every key under `co/inside/…`, e.g. `co/inside/jira/…`). Point
`ASTRALER_KNOWLEDGE_ROOT` at the one the batch belongs to. `prepare.py` writes its key tree into the folder named
by `instance:` in that `brief.yaml` and `upload.py` uploads to that instance, so neither needs `--tree`. The
Worker sends a key to its instance by prefix (`ROUTES` in `workers/knowledge-gateway/wrangler.jsonc`,
`co/inside/=kb-inside`); a key outside every prefix is still found by `get_section`, but keep a new instance's
keys under one prefix so scoped searches reach it. `file_goc` is read from the data folder's parent
(`ai-inside/sources/…`) or from the data folder itself (`sources/…`).

Resolve the scripts folder once (`<scripts>` below) and reuse it. `common.py` finds the data folder: the first of
`ASTRALER_KNOWLEDGE_ROOT`, the older `ASTRA_KNOWLEDGE_ROOT`, the current folder, `./knowledge/ai-search`,
`./ai-search` that holds `brief.yaml`. It stops with a clear message when none does; nothing is ever written into
the plugin folder.
Tokens are read inside the command (`CF_TOKEN=$(npx wrangler auth token | tail -1)`; the script key for `eval.py` from
`ASTRALER_KNOWLEDGE_KEY`, the older `ASTRA_KNOWLEDGE_KEY`, or the Keychain item `astra-knowledge-api-key`) and
never printed or pasted into chat.

## A website instance needs no batch

A project whose documentation is a website can be indexed straight from it: an AI Search instance with the
*website* source reads the sitemap on a schedule, so there is no manifest, no `prepare.py` and no upload for those
pages. The Worker var `WEB` (`<project scope>=<instance>=<address prefix>`) adds the instance to the project's scope.
Creating one is the admin's job (it needs the site's `robots.txt` to allow crawling, a sitemap, and, behind
Cloudflare Access, a service token sent as headers). Up to five `<meta name="…">` tags per page become metadata;
`confluence_page_id`, `confluence_version`, `confluence_url`, `version` and `status` are the ones the Worker reads.
Spark's docs portal is the first (`kb-spark-web`, 2026-12-10). Everything below is for uploaded batches.

## A batch: prepare → approve → upload → eval

1. **Originals.** The admin puts originals in `sources/<batch>/` and says which file is the main one, which ones
   are superseded, and the batch language.
   - **A Confluence page** comes in through the Atlassian MCP, one page at a time. Call `getConfluenceContent`
     (`cloudId`: the site host, `contentId`: the page id, `detail: "full"`, `content_format: "markdown"`) and
     **save its answer to a JSON file with a tool, exactly as it came**. Never retype the page: a retyped page can
     change a number. A session that cannot save a tool answer to a file stops here and says so. Then
     `uv run --with pyyaml python3 <scripts>/confluence.py <batch> --response <file.json> --key <key> --status <draft|review|final>`
     (optional `--platform`, `--loai`, `--owner`). It writes `sources/<batch>/confluence/<page id>.md` and the
     page's manifest row with `version` = the Confluence version number, `confluence_page_id` and `source_url`;
     `tom_tat` stays for you to write. `prepare.py` puts the page id, that version and the url on the `> Source:`
     line of every part, and the Worker shows them in results, so a reader can check the page is still at that
     version (`/astra-knowledge-search` does). Running it again with a newer answer replaces the row and clears
     the summary. Fetching by REST with an API token is not built. Not measured yet: whether the longer
     `> Source:` line changes retrieval.
2. **Manifest.** Fill `batches/<batch>/manifest.csv` from the template: one row per document.
   - **`key`:** `co/…` for company knowledge, `prj/<slug>/…` for a project. This plugin fixes only
     `prj/<slug>/kn/…` (knowledge cards and ledgers) and `prj/<slug>/src/…` (source documents). Any finer tree
     under a project comes from `slugs.yaml` in the data folder or from a domain plugin; the mobile SPARK tree
     (`1-str`, `2-prd`, `3-biz`, `4-dat`, `9-arc`) is one example. Keys are lower-case ASCII, ≤ 128 characters, with folders ≤ 64 bytes.
   - **`version` is mandatory.** Take it from the source: the Confluence page version, the version in the PDF, or
     `version:` in the frontmatter. A document without one gets `1.0` only when the admin says so; otherwise write
     `?` in `hoi_lai` and ask.
   - **`tom_tat`:** 2–3 sentences in English, from the document only, with no numbers it does not contain.
     Astraler knowledge is English only (2026-11-19): `tieu_de`, `loai` and every other text that reaches the
     header block are English too. A source written in Vietnamese is uploaded as an English translation (a copy
     in the batch, the source untouched), with `ngon_ngu: en`; ask the admin when no translation exists.
   - **`tu_khoa`** (optional, `;`-separated): a term the answer hangs on that sits in a list item or bold label, not
     in any heading, e.g. `ICE Score` in Bets and Roadmapping. `prepare.py` adds it to the title of the part that
     contains it (whole phrase, same case). The text is not changed. Use it only for a measured miss in eval.
   - **Contradictions or missing references inside a document** go to `batches/<batch>/mo-ho.md`. Never fix the
     content. `hoi_lai` is only for things that block the upload.
   - Reading many documents to write summaries: spread them over a few subagents, read-only, each returning JSON.
   - **A batch that repeats an earlier one** (a project's next push): first
     `uv run --with pyyaml python3 <scripts>/summaries.py <batch> --from <previous batch>`. A row with no `tom_tat`
     takes the previous one when the two cleaned sources are at least 90% alike (Spark reused most summaries this
     way, 2026-11-18 and 11-24); `ghi_chu` says so. It lists reused summaries that name a word or id the new
     source lost (renamed? fix the summary), and writes what is left to `batches/<batch>/tom_tat-todo.json`.
   - **Before preparing:** `summaries.py <batch> --check`: every summary present, English, and no id or number
     its source lacks. It changes nothing; exit 1 lists what to fix.
3. **Split with the script, never by hand:**
   `uv run --with tiktoken --with openpyxl python3 <scripts>/prepare.py <batch>`.
   It writes `kb-mobile/<key>` and `batches/<batch>/parts.csv`. It skips (and lists) a row with `loai_bo` or
   `hoi_lai`, no version, no `tom_tat`, or a Vietnamese `tom_tat`; a Vietnamese `tieu_de` or `loai` is listed
   to check.
   - **The upload copy is cleaned** (`common.clean_source`; the source in `sources/` is not changed): heading
     pins `{#id}` go (`## Market Power {#mp}` → `## Market Power`, also in the title); a `<details>` holding a
     Mermaid source goes (the rendered picture stays as its alt text); a `:::note` whose title or first line is
     "Source…" goes; an image becomes `(Image: <alt>)`; a link to another page or an anchor keeps its text only
     (http(s) links stay); `*italics*` lose their stars. Code fences and code spans are left alone. Spark cleaned
     its pages this way by hand from 2026-11-18: about 20% smaller, cleaner results. `--raw` keeps everything
     but the pins.
   - **It checks that no text was lost:** the parts, joined without their header blocks, must hold every line of
     the cleaned document. A line missing is printed under `MẤT CHỮ` and the script exits 1: do not upload, tell
     the plugin's Builder.
   - A long list with no blank lines is cut between its lines, so no part goes over the budget.
   - Removing pins renames a part whose first heading
   carried one (`…/03-market-power-mp.md` → `…/03-market-power.md`): re-preparing an uploaded batch leaves the
   old keys on AI Search until the admin approves `upload.py --prune`. Text before a document's first heading
   becomes a part labelled `Introduction` (`…/01-intro.md`; before 2026-11-19 `Mở đầu`, `…/01-mo-dau.md`).
4. **Review gate (Claude), then the admin's approval.** Start a fresh Claude subagent, read-only, on the batch:
   the manifest, `parts.csv`, a sample of the parts in `kb-mobile/` and their sources. It reports, it does not
   edit:
   - every `tom_tat` says only what its document says, in English, with no number or decision it lacks;
   - keys follow the layout (`co/…`, `prj/<slug>/kn/…`, `prj/<slug>/src/…`, the tree in `slugs.yaml`), and a
     `--prune` prefix, if one is planned, holds nothing outside this batch;
   - `version`, `is_latest`, `status`, `doc_date` match the source, and an archived version is `false` and
     `superseded`;
   - nothing from the never-upload list: tokens, keys, passwords, personal data, rows marked `loai_bo`, documents
     meant for only some people;
   - contradictions are in `mo-ho.md`, not fixed in the text.
   Fix what it finds and run it again until it is clean. For now this gate replaces the Codex review (the admin
   confirmed, 2026-11-25). Then **stop for the admin's approval** of the manifest, the diff and the review.
5. **Upload:** `CF_TOKEN=… uv run --with requests --with pyyaml python3 <scripts>/upload.py <batch> --no-wait`.
   - Add `--prune <prefix>` (for example `co/pm/` or `prj/lumo/`) only when the batch replaces everything under
     that prefix, and only with the admin's yes. Prune lists the whole instance first: a failed or rate-limited
     page is retried, and the count must match the API's `total_count`, else it stops without deleting. If it
     stops, wait for indexing and deletes to settle and run it again. It prints the items listed, how many are
     stale and how many were deleted.
   - Indexing drains slowly, roughly 10 files a minute. Wait until every item is `completed` before running an eval.
6. **Eval:** `uv run --with requests --with pyyaml python3 <scripts>/eval.py` for the batch's real questions
   (10–30 in `eval/questions.yaml`, each with its expected source). `--instance kb-inside` searches one instance
   only; without it the questions go through the Worker's routing (`bo_loc.folder_prefix: inside`). A batch in a
   second instance also changes unscoped and `company` searches of the first: run `eval41.py` after it too. `eval41.py` replays the 41 questions of the first
   batch (it reads `eval/queries.json` next to the data folder and the manifest of batch `upstream-76c074e`, so it
   only runs on the admin's current data). Report the position of the right source, not just hit or miss.

**A project's batch:** `/astra-knowledge-project push` writes `knowledge-outbox/<slug>-<date>/` in the
project, with `files/` and a manifest already keyed `prj/<slug>/kn/…` and `prj/<slug>/src/…`.
1. Copy the folder to `sources/<batch>/` and the manifest to `batches/<batch>/`.
2. If `slugs.yaml` defines a tree for the project (SPARK for a mobile project), re-key its standard documents
   (PRD, bet, experiment…) from `prj/<slug>/src/…` into that tree. No tree defined: leave the keys as they are.
3. Fill in the summaries, then follow steps 3–6.

## Lessons that decide search quality (measured)

On the 41 questions, these changes took right-section-at-1 from 53% to 76% (the old self-built base: 78%) and
right-document-in-top-5 to 100%; the embedding model and reranking did not help. Numbers per change are in this
plugin's repo, `docs/history/mot-kho-kien-thuc.md`.

1. **One part ≈ one chunk.** The instance chunks at 1024 tokens. Split documents into files of at most 900 tokens
   (cl100k), by `##`, then `###`, then paragraphs. Never cut inside a table or a code block; a long table is split
   by rows and repeats its header row.
2. **The document summary goes in part 1 only.** Repeating it in every part made all parts of a document embed
   alike: one long document then filled every result and the right section sank.
3. **The part title lists every section and sub-section in it**, in full: `# <title> — <## names>; <### names>`.
   An elided "A … D" hid the sections in between; adding `###` names lifted right-section-at-1 from 71% to 76%.
4. **Spreadsheets become markdown, one `##` per sheet**, with rows as table rows. An uploaded `.xlsx` has no
   headings, so search cannot tell which sheet an answer came from.
5. **The table of contents (`_map.md`) is not a search hit.** It names every topic and crowded real answers out.
   The Worker drops keys starting with `_` from results; `get_document "_map.md"` still reads it.
6. **At most two results per document** (Worker side), so one long document cannot take all the slots.
7. **Embedding model:** `qwen3-embedding-0.6b` with 1024-token chunks beat `bge-m3` with 512-token chunks: 82%
   against 68% right document at position 1. The model is fixed when an instance is created; a comparison needs a
   second instance.
8. **Reranking** (`bge-reranker-base`, the only supported model, which reads 512 tokens) made results worse and
   slower on 2026-11-13. The admin turned it on on 2026-11-18 (`brief.yaml`); not measured since. With it on, the
   reranker scored short "What is X?" questions 0.06–0.18, so any reranking threshold cut them: the Worker sends
   `reranking.match_threshold: 0` (0.6.1) and the instance `score_threshold` is 0 (2026-11-19). Measure before
   changing either.
9. **Boost** cannot prefer `status = final`: text and boolean fields only boost on `exists`. Do not hand-tune
   scores for one query.

## Versions

- The latest version keeps the plain key, for example `prj/lumo/src/docs/paywall.md`, with
  `is_latest=true`. Re-uploading a key replaces the item (same id; verified).
- The previous version is uploaded again as `<name>@v<n>.md` in the project's archive folder (the one
  `slugs.yaml` names; `…/9-arc/…` in the SPARK example) with `is_latest=false` and
  `status=superseded`. There is no API to edit an item's metadata, so changing it means uploading again.
- Search filters `is_latest=true` unless `include_old_versions` is set.

## AI Search facts (checked against docs and the API, 2026-11-13)

| Limit | Value |
|---|---|
| Custom metadata | 5 fields: `version` text, `is_latest` boolean, `status` text, `platform` text, `doc_date` datetime. Changing the schema re-indexes everything. Setting 5 fields in one PUT failed (7001); add them one at a time |
| Built-in fields | `filename`, `folder`, `timestamp` (upload time, not the document's date) |
| Filters | First 64 bytes of a string; `$eq $ne $in $nin $lt $lte $gt $gte`. A whole subtree: `{"folder": {"$gte": "prj/lumo/", "$lt": "prj/lumo0"}}` |
| Keys | ≤ 128 characters; a `/` in the name becomes the folder |
| Files | Text and OCR'd PDF up to 10 MiB, other formats 4 MiB |
| Items API | upload, list (`search` on keys), get, delete, download, chunks. No metadata update |
| Cost | Billed from 2026-12-01. Free each month: 1,000 semantic queries and 5M ingest tokens. After that $0.75 per 1,000 queries; reranking is not billed separately |

**Instance changes**, after the admin's yes:
- GET the config first, then compare it with the result.
- `public_endpoint_params` is replaced whole on every PUT. The instance's public endpoint is **off**: the Worker
  reaches AI Search through its binding, so keep it off.
- Run `wrangler ai-search` commands with `CLOUDFLARE_ACCOUNT_ID` set, and never loop `wrangler ai-search
  namespace list` over every account the login can see: that created a `default` namespace on eleven of them.

## Rules

- Never upload, delete, prune or reconfigure without the admin's yes. Never touch Spark's production `kb/` or
  write to the Confluence space SPARK; reading to import is fine. Test on a project the admin picks.
- Never invent or change a number or decision from a source. Ambiguity is recorded and asked, not filled in.
- The original stays untouched in `sources/`; what is uploaded is the generated copy in `kb-mobile/`.
- After a rule here changes, re-run the eval (with the admin's yes: it spends search quota) and write the new
  numbers into this file, in the plugin's git checkout, not the installed copy.
