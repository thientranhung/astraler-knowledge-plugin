# workers/project-knowledge: the Worker behind every project knowledge base

> **Retired 2026-11-15.** Every project now goes into the one Astraler knowledge base (AI Search, via
> `/astraler-knowledge-project push` → a batch → `/astraler-knowledge-ingest`). This code is kept here, at its old
> path, as history only: do not deploy it, do not build on it. The last deployment (Lumo staging) was deleted from
> Cloudflare on 2026-11-15 (Worker, D1, Vectorize, R2, KV). Known: the "recent_changes" test fails because its changelog fixture is dated 2026-11-12.

One Worker codebase, one **deployment per project** (`https://<slug>.knowledge.astraler.com`, MCP `astra-<slug>-knowledge`), each with its own
D1, Vectorize, R2, KV and keys. It holds the project's second brain (what the project's PM pushes with `knowledge.py`) and answers the
project team through MCP. The PM knowledge base (`astra-mobile-knowledge`) is a different deployment, nothing here touches it. Contract: `../../docs/history/kb-api-v3.md`.

This folder sits outside `plugins/`, so it never ships with the plugin. The Tech lead runs it.

```
worker/src/index.ts       routes, MCP, OAuth sign-in (one file)
worker/src/sections.ts    markdown -> sections
worker/migrations/        D1 schema (docs, sections + FTS5, changes, tokens, questions)
worker/test/              vitest: node:sqlite as D1, fake Vectorize/AI (neither has a local simulator)
scripts/admin.mjs         issue / revoke / list keys
instances/                example.jsonc (template)
```

## What a deployment serves

| Door | Who | Routes |
|---|---|---|
| admin key (`API_KEY` secret) | KB admin | `/admin/*` |
| **write token** (`kbw_…`) | the project's PM | `GET /docs`, `POST /ingest-doc`, `POST /delete-doc`, `GET /questions`, `POST /questions/:id` |
| **read key** (`kbr_…`) | the project team, AI clients | `/mcp` as a fixed `Authorization: Bearer` header, or paste it once on `/authorize` (OAuth) |

None of the three opens another door. Tokens are stored as SHA-256 only, are shown once, and a revoked read key stops an
existing OAuth session at once (it is re-checked on every MCP call). The admin key also works as a reader sign-in, as `admin`.

MCP tools: `search_knowledge`, `get_section`, `get_document`, `list_documents` (same on every KB; the descriptions embed
`KB_DESCRIPTION` so a model with two KBs picks the right one), plus `ask_pm` and `recent_changes` when `KB_KIND = "project"`.
`recent_changes(since?, limit?)` reads an append-only `changes` table (a row per section added, changed or removed, written
when a push changes `content_hash`, and on delete) and the sections of the `kind = changelog` document whose heading is
`## <kb_version> · <date>`.

## New project KB

1. Copy `instances/example.jsonc` to `instances/<slug>.jsonc`, replace `<slug>` / `<Name>`, write a real `KB_DESCRIPTION`.
2. Create the resources on the company account (`wrangler d1 create`, `vectorize create --dimensions=1024 --metric=cosine`,
   `kv namespace create`, `r2 bucket create`), paste the ids in.
3. From `workers/project-knowledge/worker`: `npx wrangler d1 migrations apply astra-<slug>-knowledge --remote -c ../instances/<slug>.jsonc`, then
   `npx wrangler secret put API_KEY -c ../instances/<slug>.jsonc`, then `npx wrangler deploy -c ../instances/<slug>.jsonc`.
4. `KB_URL=https://<slug>.knowledge.astraler.com KB_API_KEY=… node scripts/admin.mjs token issue <slug>-pm write` (PM keeps it in Keychain
   `astra-<slug>-knowledge-token`), and `token issue <slug>-dev-team read` for the team. Put the URL in the project's `knowledge.yaml`
   `publish.url`.

Wrangler rejects an instance file whose ids are still empty (`kv_namespaces[0] … should have a string id`), so `deploy --dry-run` only works once the ids are filled in;
with placeholder ids the bundle builds (checked 2026-11-12: 332 KiB). Always pass `-c`: `account_id` is pinned in the instance file so wrangler cannot fall back to a personal account.

## Test and try

```bash
cd worker && npm ci && npx tsc && npx vitest run
KB_LOCAL_SERVER=8789 npx vitest run test/local-server.test.ts   # real routes on SQLite + fakes; REST and /mcp with a read key
```

Vectorize and Workers AI are remote-only in wrangler 4.160 (`wrangler dev` would write to the real index), so they are faked in
tests; real ranking and the OAuth redirect flow can only be seen on a deployed instance. Do not run `wrangler dev` on an instance file.
Why one deployment per project and not one shared index: a Vectorize query without a namespace also scans namespaced
vectors (probe on staging, 2026-11-12), so a big project would crowd out the others.
