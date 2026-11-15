# Changelog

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
