# astraler-knowledge

The Claude Code plugin for **Astraler knowledge**, the company's one knowledge base
(`https://knowledge.astraler.com`). It installs into any project folder.

| Skill | For | Does |
|---|---|---|
| `/astra-knowledge-init` | everyone, once | Checks the sign-in to Astraler knowledge; for a project owner, settles the project's slug (`prj/<slug>/`) and creates its `knowledge/` folder |
| `/astra-knowledge-search <question>` | everyone | Asks Astraler knowledge: company knowledge and the project's knowledge, kept apart, each fact with its source, version and status |
| `/astra-knowledge-project` | a project's owner | Builds the project's knowledge in its `knowledge/` folder (agent `astra-knowledge-keeper`) and packs a batch for upload |
| `/astra-knowledge-ingest` | the knowledge admin | Prepares, splits, uploads and evaluates batches. Needs a Cloudflare token |

## Install

In Claude Code, from the project folder:

```
/plugin marketplace add /Users/tranthien/Documents/2.DEV/2.PRIVATE/astraler-knowledge-plugin
/plugin install astraler-knowledge@astraler-knowledge --scope project
```

Then run `/astra-knowledge-init`. It checks the sign-in (`/mcp` → `astraler-knowledge` → Authenticate,
then sign in with your `@astraler.com` email (a one-time code is sent to it); the plugin holds no key) and, for a project owner, sets up the
project.

## Develop

```bash
uv run --with pytest --with pyyaml pytest -q plugins/astraler-knowledge/project/tests plugins/astraler-knowledge/ingest/tests
claude plugin validate .
claude plugin validate plugins/astraler-knowledge
```

The tests never call Cloudflare. `upload.py`, `eval.py` and `eval41.py` publish or spend quota: the knowledge
admin runs them, nobody else. See `CLAUDE.md` for the layout and rules, and `docs/CONTRACT.md` for what the
plugin reads from a document.
