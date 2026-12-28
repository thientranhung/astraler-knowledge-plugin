# Changelog

## 0.10.0 · 2026-12-28

The Team PM Confluence space is in Astraler knowledge, and searches run on Voyage + Qdrant (the address and the tools
are the same, nothing to change on the user's side).

- `/astra-knowledge-search`: two new scopes. `team-pm` (`co/team-pm/`): the Product Management team's current SOPs,
  standards, playbooks and plans, also part of `company`. `team-pm-records` (`co/team-pm-records/`): its weekly reports,
  sprint plans and archived pages, returned only when that scope is named.
- The older copies of 20 playbooks under `co/pm/` were replaced by the Team PM pages. A saved `co/pm/...` key of one of
  them no longer resolves; search again to get the new one.
- Worker `astra-knowledge` (server version 0.5.1): a route can be marked `separate` to stay out of broad searches; a
  document whose indexed copy is old is marked OUT OF DATE; a used-up search allowance is reported as such.
- `prepare.py`: a heading is no longer cut off from the table that follows it.
- Known gap: `/astra-knowledge-ingest` still describes loading into Cloudflare AI Search.

## 0.9.0 · 2026-12-10

A project's documentation website can be indexed as it is, with no batches (admin's decision, 2026-12-10). Spark is
the first: instance `kb-spark-web` reads the English pages of its docs portal every 6 hours.

- Worker `astra-knowledge` (server version 0.5.0): a new var `WEB` (`spark=kb-spark-web=https://spark-docs.astraler.com/`)
  adds a website instance to its project's scope and to an unscoped search; `company`, `inside` and folder scopes do
  not reach it. A website instance gets no `is_latest` filter and no key-folder filter. A result from it has the
  page address as `id` and `document`, a title made from the address, the heading the chunk opens with as its
  section, and the site's `version` and `status` from the page's `<meta>` tags. `confluence_page_id`,
  `confluence_version` and `confluence_url` meta tags give the same Confluence line and rule as 0.8.0.
  `get_section` and `get_document` take the address and return the page's `<article>` as markdown (AI Search stores
  the raw HTML; `htmlToMarkdown` in `logic.ts` reads minified pages that leave out closing tags).
- Worker fix, found on the way: `get_section`, `get_document` and `list_documents` failed on `kb-mobile` with
  "Too many subrequests" since it passed 2,500 items (2,699 on 2026-12-10): they listed the whole instance, 50
  items a request, to find one key. A lookup now asks the Items API for the keys that contain the wanted string;
  `list_documents` reads at most 40 pages a call and says when its list is incomplete. Search was not affected.
- `/astra-knowledge-search`: results whose id is a page address. `/astra-knowledge-ingest`: what a website instance
  is and that it needs no batch.
- After the release (same day, Worker only): a sign-in lasts one year (`refreshTokenTTL`, admin's decision; the
  library default was 30 days). Grants made before keep their 30 days.
- After the release (same day, Worker only): a search with `file_path` set to a page address failed, because a filter
  value holds 64 bytes at most; the page's chunks are now picked from the results.
- Known: a content selector (`article`, `.theme-doc-markdown`) made every page fail with
  `markdown_conversion_empty` on this site, so `kb-spark-web` indexes whole pages; whether navigation text hurts
  retrieval is not measured. Chunks of a website page carry no title or section label of their own. Scores of the
  two kinds of instance are merged as they come; not measured. `confluence.py` (0.8.0) has not been used on a
  real batch.

## 0.8.0 · 2026-12-10

Confluence is the source of truth; Astraler knowledge is an index and can lag (admin's decision, 2026-12-10). A part
taken from a Confluence page now says which page and which page version it was indexed from, and readers check it.

- New `ingest/scripts/confluence.py`: puts one Confluence page into a batch from the saved answer of the Atlassian MCP
  tool `getConfluenceContent` (full, markdown). Page id, title, body and version come from that one file. It writes
  the source and the manifest row (`version` = the Confluence version number, new optional columns
  `confluence_page_id`, `source_url`). REST with an API token is not built.
- `prepare.py`: a row with `confluence_page_id` gets `· Confluence: page_id=… version=… url=…` at the end of the
  `> Source:` line of every part. Other rows produce the same parts as before. No change to the instance's
  custom metadata (all five fields are in use; changing them re-indexes the instance).
- Worker `astra-knowledge` (server version 0.4.0): `search_knowledge` prints `confluence_page_id`,
  `confluence_version` and `url` under such a result; `get_section` and `get_document` end with the same line. The
  rule (compare with the page's current version through the Atlassian MCP; newer on Confluence: answer from
  Confluence and say the knowledge base lags; page gone or no permission: say so; no Atlassian tool: warn and give
  the url) is in the server instructions, the tool descriptions and, once, in any answer that holds such a part,
  so clients without this plugin (claude.ai, Claude desktop) follow it too.
- `/astra-knowledge-search`: the same check as a step. `/astra-knowledge-ingest`: how a Confluence page comes in.
- Not measured: whether the longer `> Source:` line changes retrieval. Not tried end to end until the first batch
  with Confluence pages is uploaded.

## 0.7.1 · 2026-12-10

People sign in to Astraler knowledge with their `@astraler.com` email instead of the shared team key (admin's
decision, 2026-12-10).

- Cloudflare Access application "Astraler Knowledge sign-in" sits in front of `knowledge.astraler.com/authorize`
  only (policy "Astraler team (@astraler.com + extra emails)", one-time PIN by email, 24 h session). `/mcp`,
  `/oauth/*` and `/.well-known/*` are not behind Access: MCP clients cannot pass it.
- Worker `astra-knowledge`: `/authorize` checks the Access token (`Cf-Access-Jwt-Assertion`: RS256 signature
  against the team's keys, audience, issuer, expiry, an email claim; `src/access.ts`, `test/access.test.ts`) and
  answers 403 without a valid one, so the `workers.dev` address cannot skip the sign-in. The consent page shows
  the signed-in email and has no key box. A grant is stored under the person's email (was one shared user
  `astraler`); grants made before the change keep working. New vars `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` (ids).
- The shared key still works as a Bearer token on `/mcp` for scripts (`eval.py`) and clients without OAuth.
- Skills and README: sign-in is by email, not by a key from the knowledge admin.

## 0.7.0 · 2026-11-25

One Worker, two AI Search instances: `kb-inside` holds Astraler's internal Jira and Confluence how-to (keys `co/inside/…`) (admin's
decision, 2026-11-25), next to `kb-mobile`. Still one MCP endpoint and the same four tools.

- Worker `astra-knowledge` (`workers/knowledge-gateway`): a new var `ROUTES` (`co/inside/=kb-inside`: every Inside key
  sits under `co/inside/`, agreed with the Inside session) sends a key prefix to an instance; other keys stay in `INSTANCE` (`kb-mobile`). `scope: "inside"` searches
  `kb-inside` only; a folder under `co/inside/` searches it too; a project or another folder searches
  `kb-mobile`; `company` and no scope search both and merge by score (two billed queries; the merge is not
  measured yet, and it holds only if `kb-inside` has the same model, chunking and reranking as `kb-mobile`).
  `get_section`, `get_document` and a `file_path` search use the instance that holds the key: the routed one
  first, then the others, so a prefix missing from `ROUTES` is still found. `list_documents` lists both. An
  instance that fails drops out of a merged search, and the result says which one was not searched. Tool, scope and server
  descriptions name the internal how-to, so clients ask the knowledge base about Jira and Confluence.
- Worker fix: the eval override (`_instance`) and the item cache were module variables shared by every request
  of an isolate, and requests interleave at each await: one call could read another's instance. Both are per
  request (the cache per instance) now. The MCP tools moved to `src/mcp.ts` so they are tested on a fake
  namespace (`test/instances.test.ts`). `INSTANCES` lists `kb-mobile,kb-inside`. Server version 0.3.0.
  Reaches users once the admin creates `kb-inside` and deploys the Worker.
- `/astra-knowledge-search`: the `inside` scope and when to use it.
- `prepare.py` writes its key tree into the folder of the `instance:` in `brief.yaml` (was always `kb-mobile`
  unless `--tree`), so a data folder per instance (`ai-inside/`) needs no flag; `file_goc` may also be relative
  to the data folder (`sources/…`).
- `prepare.py`: a document that keeps `#` headings after its title (chapters, "# 5. Steps for a new project") is
  cut and labelled by them first; before, two chapters' steps ran together under one label.
- `clean_source` (0.6.2) broke a link whose address is in angle brackets or holds parentheses
  (`[text](<https://…(Product-functional-groups)>)` became `text>)`); links are now parsed, not matched by a
  regex. Both found by the review gate on the first `kb-inside` batch. Italics: a star now opens only after a
  space, a line start or an opening bracket and before a letter or digit, so `prd-*.md … bet-*.md` keeps its
  stars. Anything prepared with 0.6.2 is prepared again before upload. On a copy of `upstream-76c074e` the
  cleaned and raw trees have the same 173 parts and keys; only italics and link targets differ.
- `eval.py --instance <name>` searches one instance only.

## 0.6.2 · 2026-11-25

Lessons from Spark's four batches (2026-11-16 to 11-24), and the admin's review gate.

- `prepare.py` cleans the upload copy of a Markdown page (`common.clean_source`; `sources/` is not changed): a
  `<details>` holding a Mermaid source, a `:::note` that only says "Source: …", image markup (now
  `(Image: <alt>)`), the targets of links to other pages or anchors (the text stays; http(s) links stay) and
  `*italics*`, besides the heading pins of 0.6.0. Code fences and spans are untouched; `--raw` keeps all but
  the pins. Spark did this by hand from 2026-11-18. On a copy of Spark's 2026-11-24 batch the parts are about 18%
  smaller (507 → 418 files). Re-preparing a batch changes its parts: a `--prune` run removes the old keys.
- `prepare.py` checks that no line of the cleaned document is missing from its parts, and exits 1 with the lines
  when one is (it used to be a manual step).
- `prepare.py` cuts a long list with no blank lines between its lines: 16 parts over 900 tokens on that batch
  (card intros, change histories) became 0.
- `prepare.py` skips a row whose `tom_tat` is Vietnamese and lists a Vietnamese `tieu_de` or `loai`. A name in
  an English sentence ("Thiện decided") passes.
- New `summaries.py`: `--from <previous batch>` reuses a summary when the cleaned sources are ≥ 90% alike, lists
  reused summaries with a word or id the new source lost (renamed?), and writes what is left to
  `tom_tat-todo.json`; `--check` checks every summary (present, English, no id or number its source lacks).
  On that batch it reused 85 of 118. Spark had corrected five summaries by hand: three were reused and flagged
  with the ids Spark removed (I-030, I-027, O-077), the other two were not reused (left to write).
- `knowledge.py export` takes `tieu_de` from the frontmatter `title:` first, then the first `# ` line, then the
  file stem (a Docusaurus page often has no `# ` line).
- `/astra-knowledge-ingest`: a Claude review gate before the admin's approval (a fresh read-only subagent
  checks summaries, keys, metadata, the never-upload list); for now it replaces the Codex review (admin confirmed 2026-11-25). The
  reranking lesson now says the admin turned reranking on on 2026-11-18 and what the Worker does about it.
- `/astra-knowledge-project update` splits a large scope into several keeper runs, one after another, by source
  folder; only the last part bumps `kb_version` and writes the CHANGELOG entry (Spark's 118-document run hit a
  ten-minute tool limit).

## 0.6.1 · 2026-11-20

- Worker `search_knowledge` sends `reranking.match_threshold: 0` on every search, next to its own retrieval
  threshold. With reranking on, the reranker scored short "What is X?" questions at 0.06–0.18 and the instance
  `score_threshold` 0.4 cut every hit, so plain questions returned 0 results (found by App Inception, 2026-11-19;
  they set the instance `score_threshold` to 0 the same day). The instance setting can no longer empty a search.
  Reaches users once the admin deploys the Worker.
- `upload.py --prune`: the item listing no longer ends early on a failed page. A 429, a 5xx, `success: false` or a
  connection reset used to read as the last page, so prune worked from a partial list (1,100 of 2,702 items) and
  reported "0 stale" with 916 left (reported from App Inception). Each page is now retried with backoff, the
  total must match `result_info.total_count`, and prune stops without deleting when it does not. Each delete is
  checked, and the summary prints listed / stale / deleted.

## 0.6.0 · 2026-11-19

- Astraler knowledge is English only (admin's decision, 2026-11-19). `prepare.py` writes the header block in
  English: `Project <Slug>` / `Company`, `part i/n`, `Summary:`, `Source:` (was `Dự án`, `Công ty`, `phần`,
  `Tóm tắt`, `Nguồn`). `knowledge.py export` labels sources `Document` and warnings `Warning` (was `Tài liệu`,
  `Cảnh báo`). The ingest skill and `CONTRACT.md` ask for an English `tom_tat`. Batches already uploaded keep the
  old header until they are prepared and uploaded again.
- `/astra-knowledge-search` and the Worker's instructions: translate the question into English, keeping terms
  and ids as written, and search only that; the second Vietnamese search from 0.5.2 is gone (App Inception's
  rerun: English and Vietnamese both 5/14 at position 1). The Worker text reaches users once the admin deploys.
- `prepare.py` drops docs-site anchor pins at the end of headings (`## Market Power {#mp}` → `## Market Power`)
  in the upload copy, outside code fences, and in the document title; the source is not changed. The pins were
  noise in chunk titles and bodies (reported from App Inception: 1,733 pins across the current source batches).
  Part keys built from a pinned heading lose the pin's slug, so re-preparing an uploaded batch leaves the old
  keys on AI Search until a `--prune` run.
- `knowledge.py export` drops the pin from the manifest title (`tieu_de`) too.
- A part that starts before the first heading is labelled `Introduction` (key `…/01-intro.md`) instead of
  `Mở đầu` (`…/01-mo-dau.md`): the label showed up in search results as a Vietnamese section title on English
  documents (reported from App Inception, 76 parts under `prj/inception/`). Re-preparing renames these keys too.

## 0.5.2 · 2026-11-18

- `/astra-knowledge-search` searches in English first: the agent translates a Vietnamese question itself
  (names and ids kept), adds the Vietnamese wording when the English results are thin or the scope holds
  Vietnamese documents, and merges by section id. Before, English was only a retry after nothing was found.
  Reported from Spark: the Vietnamese query ranked an unrelated page first, the English one had three
  relevant hits.
- The Worker's server instructions and the `q` description say the same (`workers/knowledge-gateway`);
  they reach users once the admin deploys the Worker.

## 0.5.1 · 2026-11-18

- `knowledge.py check`: a card hash made only of digits (`608746132551`) no longer reads as changed. Unquoted,
  YAML loads it as a number (and `0` + digits 0-7 as octal); `check` now compares what YAML made of it.
  Reported from Spark's keeper run.
- The keeper writes every hash in quotes; the template README example is quoted.

## 0.5.0 · 2026-11-16

- `knowledge.py export`: a source page with no `version:` in its frontmatter now takes `docsVersion` from
  `astra-docs.config.json` in the project root (the astra-document docs site versions its pages as one set),
  else the new `source_version` in `knowledge.yaml`. The manifest's `ghi_chu` names where the version came
  from. Before, every such page was flagged "thiếu version" (Spark's first export: 64 pages).

## 0.4.0 · 2026-11-16

- **Renamed** the skills and the agent from `astraler-knowledge-*` to `astra-knowledge-*`:
  `/astra-knowledge-init`, `/astra-knowledge-search`, `/astra-knowledge-project`, `/astra-knowledge-ingest`, and the
  agent `astra-knowledge-keeper` (subagent type `astraler-knowledge:astra-knowledge-keeper`). The old slash
  commands are gone; anything that calls them must use the new names.
- Unchanged: the plugin name `astraler-knowledge` (install with `astraler-knowledge@astraler-plugins`), the MCP
  server `astraler-knowledge` and its sign-in, and the tool names.
- The search skill says the old server `pm.kb.astraler.com` is deleted.

## 0.3.0 · 2026-11-15

- `knowledge.py push` and `pull-questions` are removed, with `--publish-url`: the per-project Worker they
  talked to is retired. A project's knowledge goes out only as a batch (`/astraler-knowledge-project push`
  → `knowledge.py export` → the admin's `/astraler-knowledge-ingest`). A `url:` left in `knowledge.yaml` is ignored.
- The repo now holds the MCP Worker `astra-knowledge` (`workers/knowledge-gateway`, knowledge.astraler.com)
  and, as history only, the retired per-project Worker (`workers/project-knowledge`). Neither ships with the plugin.
- Design history moved to `docs/history/`.
- Install from the shared marketplace: `/plugin marketplace add thientranhung/astraler-plugins`, then
  `/plugin install astraler-knowledge@astraler-plugins --scope project`.

## 0.2.0 · 2026-11-14

- New `/astraler-knowledge-init`: checks the sign-in, picks the project's slug (`prj/<slug>/` in Astraler
  knowledge) and creates `knowledge/`.

## 0.1.0 · 2026-11-14

- First release, split out of `astra-mobile-method`: `/astraler-knowledge-search`, `/astraler-knowledge-project`
  with the `astraler-knowledge-keeper` agent, `/astraler-knowledge-ingest`.
