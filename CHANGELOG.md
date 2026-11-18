# Changelog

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
