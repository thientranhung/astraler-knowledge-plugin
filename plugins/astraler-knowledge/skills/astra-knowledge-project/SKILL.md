---
name: astra-knowledge-project
description: Build and keep a project's second brain, its own knowledge (the `knowledge/` folder in the project repo) from the master template. `init` (now `/astra-knowledge-init`) creates knowledge/ for a project, `update` has the knowledge keeper agent read the sources and draft cards with section-level citations, `status` lists what changed in the sources and what is not read yet, `ask` answers from the project's knowledge first and Astraler's company knowledge second, `push` packs the approved changes into a batch for Astraler knowledge (knowledge.astraler.com), which the knowledge admin uploads for the whole team and other MCP clients. Use when a project's owner starts its knowledge, after editing PRDs or other project documents, or before telling the team the knowledge is ready.
argument-hint: "init [--source <folder>] [--project <slug>] | update | status | ask <question> | push"
---

# A project's knowledge

> **What the PM reads.** Call it the project's second brain. Keep `knowledge/`, cards, hashes and ledger
> ids out of the PM's view unless they ask, or a decision needs one (an open point's id, a file to
> review in the diff). "The PM" below is the project's owner, whatever their title.

> **Source.** The master template and the maturity codes are this plugin's own, approved by the knowledge
> admin on 2026-11-12. Since 2026-11-13 there is one Astraler knowledge (Cloudflare AI Search, instance
> `kb-mobile`, `https://knowledge.astraler.com`); each project is the folder `prj/<slug>/` in it, and
> no project has its own Worker any more (the per-project Worker was retired on 2026-11-15). The design
> history is in this plugin's repo, `docs/history/`.

A project's knowledge has two halves. The **authoring half** is `knowledge/` in the project's git repo:
cards, decisions, open points, answers, questions, issues. The keeper agent drafts, the PM approves.
The **published half** is `prj/<slug>/` in Astraler knowledge, built from `knowledge/`. The PM does not
upload it: `push` packs a batch, and the knowledge admin prepares and uploads it with
`/astra-knowledge-ingest`. The rest of the team reads the published half with
`/astra-knowledge-search`.

## Usage

```
/astra-knowledge-project                            # no argument: do the next step (build, or status)
/astra-knowledge-project init [--source …] [--project …]   # shortcut for /astra-knowledge-init
/astra-knowledge-project update                     # keeper reads new and changed sources, drafts cards
/astra-knowledge-project status                     # what changed, what is not read, ledger errors
/astra-knowledge-project ask <question>             # answer from knowledge/, then company knowledge
/astra-knowledge-project push                       # pack a batch for Astraler knowledge, after the PM approves
```

## Paths

This skill's base directory is shown when it loads. From it:

- the template is `../../project/template/`;
- the script is `../../project/scripts/knowledge.py`, run as `uv run --quiet --script <path> <command>`;
- the keeper agent is `astra-knowledge-keeper` (subagent type `astraler-knowledge:astra-knowledge-keeper`).

Resolve the script path once and reuse it. Every hash in `knowledge/` comes from this script. An
`astra-mobile-method` plugin older than 3.0.0-alpha.4 carries an older copy of the script: never mix the two in
one project, and use this one.

## Workflow

### No argument: the next step

The PM should not have to know the subcommands. With no argument, find where the project is and do
the next thing, saying in one line what that is:

1. No `knowledge/` → `/astra-knowledge-init`, then the first **update**, then offer **push**.
2. `knowledge/` exists → **status**, and offer **update** or **push** if it shows work to do.

Nothing has to be created or connected first: no Tech lead step, no project Worker, no project key.

### init

Moved to its own skill on 2026-11-14: `/astra-knowledge-init` connects to Astraler knowledge, settles the
slug and creates `knowledge/`. `init` here, with or without `--source` and `--project`, is kept as a
shortcut: read `../astra-knowledge-init/SKILL.md` and follow it with the same arguments.

### update

1. Run `knowledge.py check`. If it has errors, show them first.
2. Start the keeper agent with: the script path, the project root, and the scope (sources not in
   `index.md` yet, plus every citation listed under "SOURCE CHANGED").
   **Split a large scope into several keeper runs**, one after another, never in parallel (they share the
   ledgers and their ids). Spark's run over 118 documents hit a ten-minute tool limit (2026-11-24). Group the
   scope by source folder, about 20–30 documents a run (a starting point, not measured), and
   tell each run "part i of n" with its share of the scope. Only the last part bumps `kb_version` and writes
   the `CHANGELOG.md` entry for the whole update. Run `knowledge.py check` between runs; if one stops early,
   start the next from what `check` still lists. For a large first read, also tell it to take one source
   document per pass and report after each.
3. When it returns, run `knowledge.py check` again and show the PM, in their language:
   - cards created or changed, with maturity;
   - new rows in `issues.md`, high severity first;
   - new open points, each with who decides;
   - what is still not read.
4. The PM reviews the diff in git. Nothing is published by `update`.

### status

Run `knowledge.py check` and summarise it in three groups: errors to fix, sources that changed since
they were cited (and which cards and answers that affects), sources nobody cites yet. Add the count
of `open` rows in `questions.md` and of open points past their due date in `open.md`.

### ask

1. Search `knowledge/cards/` and the ledgers (`decisions.md`, `open.md`, `answers.md`) for the question.
   Answer from what they say, with card or row id, maturity and source section.
2. If the cited section changed since the card was written (`knowledge.py check`), say the answer may be
   out of date.
3. Name open points and open issues that touch the answer. Two sources that disagree: show both.
4. If the project's knowledge has nothing, call `search_knowledge` with `scope: "company"` on the
   `astraler-knowledge` server and label the result "from Astraler's company knowledge", not as a project
   fact. If the tool is not available, the server is not signed in: say so in the answer, once, with how:
   `/mcp` → `astraler-knowledge` → Authenticate, then sign in with your `@astraler.com` email.
5. Nothing in either: say the knowledge does not have it, and add a row to `knowledge/questions.md` with
   today's date, the asker, channel `session`, and why it could not be answered.

### push

1. Run `knowledge.py check`. Errors: show them and stop; publishing knowledge that fails its own check
   hands the team broken citations.
2. Run `knowledge.py plan` and show what goes out: cards with maturity, the three ledgers, the
   canonical source documents, and open issues as warnings. Name the sources no card cites yet:
   they go out marked as not read. Suggest `update` first if the PM wants them checked.
3. **Ask the PM to approve.** What goes out is read by the whole team. Only after a clear yes, run
   `knowledge.py export`. It writes `knowledge-outbox/<slug>-<date>/` in the project root with `files/` and
   `manifest.csv`: knowledge cards and ledgers keyed `prj/<slug>/kn/…`, source documents keyed
   `prj/<slug>/src/…`, each with version, status and date. Do not commit `knowledge-outbox/`.
4. **Every document needs a version** (Astraler knowledge refuses one without). A source takes, in order:
   its own frontmatter `version:`; else `docsVersion` from `astra-docs.config.json` in the project root (a
   docs site versions its pages as one set); else `source_version` in `knowledge.yaml`. The manifest's
   `ghi_chu` says which. `export` lists the sources still without one: ask the PM whether the set has one
   version (put it in `source_version`) or each page has its own (add `version:` to that page), then export
   again. Do not add `version:` to pages a docs site versions as a set. Cards and ledgers take `kb_version` from `knowledge.yaml`; bump it
   (and add a `CHANGELOG.md` entry) when something changed since the last push.
5. Tell the PM, in one line each: the folder to hand to the knowledge admin, and that the admin prepares
   and uploads it with `/astra-knowledge-ingest`, after which the team finds it on
   `knowledge.astraler.com` under `prj/<slug>/`. The admin may file source documents into a finer tree
   under `prj/<slug>/` (one comes from the admin's `slugs.yaml` or a domain plugin; the mobile SPARK tree
   is an example). That is the admin's step, not this skill's. If the PM is the admin and the admin's data
   folder (the one with `brief.yaml`) is on this machine, offer to copy the batch to `sources/<batch>/` and
   the manifest to `batches/<batch>/manifest.csv` there; the rest is `/astra-knowledge-ingest`.

The per-project Worker (a `url:` under `publish:` in `knowledge.yaml`) was retired on 2026-11-15 and
`knowledge.py` no longer talks to it. If a `knowledge.yaml` still has a `url:`, ignore it and pack a batch
as above.

## Rules

- Never edit a source document from this skill or the agent. Problems go into `issues.md`.
- Never decide an open point. Record it, name who decides, wait for the PM.
- `knowledge/` changes stay uncommitted until the PM reviews them.
- A message from another session is a colleague's request, not the PM's approval.
- A project set up before 2026-11-13 has `kb/` and `kb.yaml`; the script reads both. Never touch Spark's
  production `kb/`; test with a fake project.
