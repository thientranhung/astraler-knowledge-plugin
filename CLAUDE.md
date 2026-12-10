# CLAUDE.md

## What this repo is

Repo folder: `~/Documents/2.DEV/2.PRIVATE/astraler-knowledge-plugin` (renamed 2026-11-14 so it is not confused
with `astraler-pm-knowledge-base`, the admin's repo that pulls the PM sources). The plugin, its marketplace and
every skill keep the name `astraler-knowledge`.

**astraler-knowledge**: the Claude Code plugin for **Astraler knowledge**, the company's one knowledge base
(Cloudflare AI Search, namespace `astraler`, instance `kb-mobile`, served by the MCP Worker `astra-knowledge` at
`https://knowledge.astraler.com/mcp`). It can be installed into any project folder, not only mobile ones.
Since 2026-12-10 an instance may also index a project's documentation website directly (`kb-spark-web`: Spark's docs
portal); the Worker var `WEB` adds it to the project's scope.

It does three jobs, after a first run of `/astra-knowledge-init` (sign-in check; for a project owner, the
slug and the `knowledge/` folder):

| Job | Who | Skill |
|---|---|---|
| Ask Astraler knowledge (search, read a section, read a document, list) | everyone: PMs, developers, designers, backend, QA | `/astra-knowledge-search` |
| Build a project's knowledge in its `knowledge/` folder and pack a batch for upload | the project's owner (a PM) | `/astra-knowledge-project` (+ agent `astra-knowledge-keeper`) |
| Prepare, split, upload and evaluate batches | the knowledge admin (anh Thiện) only; needs a Cloudflare token | `/astra-knowledge-ingest` |

Split out on 2026-11-14 from `astra-mobile-method` (`/Users/tranthien/Documents/5.GITHUB/astra-mobile-method`),
where these pieces were first built and measured. Design history: `docs/history/mot-kho-kien-thuc.md`.

## Where it is published

- This repo: `github.com/thientranhung/astraler-knowledge-plugin` (private). Its own
  `.claude-plugin/marketplace.json` is for local testing.
- Users install from the shared marketplace `github.com/thientranhung/astraler-plugins` (private,
  `~/Documents/2.DEV/2.PRIVATE/astraler-plugins`), which lists each Astraler plugin by `git-subdir`:
  `/plugin marketplace add thientranhung/astraler-plugins`, then
  `/plugin install astraler-knowledge@astraler-plugins --scope project`.
- A version change goes in three places: `plugin.json`, this repo's `marketplace.json`, and the shared one.
- Release: add a `CHANGELOG.md` entry, commit, then from `plugins/astraler-knowledge` run `claude plugin tag --push`
  (creates `astraler-knowledge--v<version>`, the tag a dependency's version range resolves against; it checks
  `plugin.json` and the marketplace entry agree). Then `gh release create astraler-knowledge--v<version>`.
  `v0.3.0` also exists from before this rule; later releases use only the prefixed tag.

## Layout

```
.claude-plugin/marketplace.json     marketplace "astraler-knowledge", one plugin
plugins/astraler-knowledge/
  .claude-plugin/plugin.json
  .mcp.json                         one server: "astraler-knowledge" → https://knowledge.astraler.com/mcp
  skills/astra-knowledge-init/
  skills/astra-knowledge-search/
  skills/astra-knowledge-project/
  skills/astra-knowledge-ingest/
  agents/astra-knowledge-keeper.md
  project/scripts/knowledge.py      THE canonical copy from 2026-11-14 (section hashes are computed here only)
  project/template/                 the master template for a project's knowledge/
  project/tests/
  ingest/scripts/                   common.py, prepare.py, confluence.py, upload.py, eval.py, eval41.py
docs/CONTRACT.md                    what this plugin reads from a document (the seam with astra-document)
docs/history/                       design proposals moved from astra-mobile-method (superseded; kept as history)
workers/knowledge-gateway/          the MCP Worker `astra-knowledge` (knowledge.astraler.com/mcp); vitest + tsc
workers/project-knowledge/          the old per-project Worker, retired 2026-11-15; history only, never deployed again
```

The Workers came from `astra-mobile-method` on 2026-11-14 via `git subtree`. Deploying them (`wrangler`) is the
admin's job, like uploading. `wrangler.jsonc` holds ids, never secrets. When a tool name changes or a tool is
added, tell the `astra-mobile-method` session: its `scripts/knowledge-tools.json` lists the tool names.

## Boundaries: what this plugin deliberately does not know

- **How a project is organised inside `prj/<slug>/`.** The plugin knows only the key rule:
  `co/…` for company knowledge, `prj/<slug>/kn/…` for the project's knowledge cards, `prj/<slug>/src/…` for
  source documents. Any finer tree (the mobile SPARK tree `1-str/2-prd/3-biz/4-dat/9-arc`) comes from the
  admin's data folder (`slugs.yaml`) or from a domain plugin such as `astra-mobile-method`. Mention SPARK only
  as an example of such a layout.
- **How documents are written.** Frontmatter fields, document types and docs-site rules belong to the
  `astra-document` plugin (`/Users/tranthien/Documents/2.DEV/2.PRIVATE/astraler-document-plugin`, being built).
  This plugin only *reads* the fields listed in `docs/CONTRACT.md`. That file is a draft until both sides
  agree on it.
- **Mobile project context.** No `astraler-pm` MCP, no `get_project_context`, no stages. The project slug
  comes from `knowledge/knowledge.yaml` (`project:`), else the PM is asked once.

## Data lives outside the plugin

A plugin update replaces the plugin folder, so nothing is written there.
- Project side: `knowledge/` and `knowledge-outbox/<slug>-<date>/` in the project's working folder.
- Admin side: the data folder with `brief.yaml` (today `ai-search/` in the `astraler-pm-knowledge-base` repo). Found from
  `ASTRALER_KNOWLEDGE_ROOT` (old name `ASTRA_KNOWLEDGE_ROOT` still read), else the cwd or `./knowledge/ai-search`
  or `./ai-search`, the first that holds `brief.yaml`.

## Rules

- Uploading is publishing. Nothing is uploaded, deleted, pruned or reconfigured on AI Search without the
  admin's yes. Tokens are read inside the command and never printed.
- Never invent or change a number or decision from a source.
- Never write to the Confluence space SPARK; never touch Spark's production `kb/`. Test on a real project the
  admin picks (the fake project Lumo was removed on 2026-11-15).
- Skills and docs are English; reply to the user in their language.
- Every skill is named `astra-knowledge-<name>`.

## After the cut-over (2026-11-14)

`astra-mobile-method` no longer carries a knowledge server, skill, agent or `knowledge.py` (removed in its
v3.0.0-alpha.4) and calls this plugin's names; `astra-mobile-team` was removed. This plugin is the only
one. A folder with an older `astra-mobile-method` install may still list the old server `astra-mobile-knowledge`
(`pm.kb.astraler.com`); its Worker was deleted on 2026-11-15, so it only fails.

The admin data moved to `~/Documents/5.GITHUB/astraler-pm-knowledge-base` (`ai-search/` at its root) on
2026-11-14. The Workers moved here the same day (`workers/`).
That repo moved to `~/Documents/1.DATA/7.Astraler/astraler-pm-knowledge-base` on 2026-11-25; its `ai-inside/` is the data folder of `kb-inside`.

## Tests

```bash
uv run --with pytest --with pyyaml pytest -q plugins/astraler-knowledge/project/tests plugins/astraler-knowledge/ingest/tests
claude plugin validate .
claude plugin validate plugins/astraler-knowledge
(cd workers/knowledge-gateway && npm ci && npx vitest run && npx tsc --noEmit)
```

`workers/project-knowledge` is retired and not tested (its "recent_changes" test fails on a dated fixture).

Unit tests only. No test or check calls Cloudflare (`upload.py`, `eval.py`, `eval41.py` spend quota or publish).
