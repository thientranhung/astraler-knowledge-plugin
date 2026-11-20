# Changelog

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
