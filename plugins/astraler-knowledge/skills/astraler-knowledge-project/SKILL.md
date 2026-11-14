---
name: astraler-knowledge-project
description: Build and keep a project's second brain, its own knowledge (the `knowledge/` folder in the project repo) from the master template. `init` creates knowledge/ for a project, `update` has the knowledge keeper agent read the sources and draft cards with section-level citations, `status` lists what changed in the sources and what is not read yet, `ask` answers from the project's knowledge first and Astraler's company knowledge second, `push` packs the approved changes into a batch for Astraler knowledge (knowledge.astraler.com), which the knowledge admin uploads for the whole team and other MCP clients. Use when a project's owner starts its knowledge, after editing PRDs or other project documents, or before telling the team the knowledge is ready.
argument-hint: "init [--source <folder>] [--project <slug>] | update | status | ask <question> | push"
---

# A project's knowledge

> **What the PM reads.** Call it the project's second brain. Keep `knowledge/`, cards, hashes and ledger
> ids out of the PM's view unless they ask, or a decision needs one (an open point's id, a file to
> review in the diff). "The PM" below is the project's owner, whatever their title.

> **Source.** The master template and the maturity codes are this plugin's own, approved by the knowledge
> admin on 2026-11-12. Since 2026-11-13 there is one Astraler knowledge (Cloudflare AI Search, instance
> `kb-mobile`, `https://knowledge.astraler.com`); each project is the folder `prj/<slug>/` in it, and
> no project has its own Worker any more. The design history is in the `astra-mobile-method` repo, where
> these pieces were first built.

A project's knowledge has two halves. The **authoring half** is `knowledge/` in the project's git repo:
cards, decisions, open points, answers, questions, issues. The keeper agent drafts, the PM approves.
The **published half** is `prj/<slug>/` in Astraler knowledge, built from `knowledge/`. The PM does not
upload it: `push` packs a batch, and the knowledge admin prepares and uploads it with
`/astraler-knowledge-ingest`. The rest of the team reads the published half with
`/astraler-knowledge-search`.

## Usage

```
/astraler-knowledge-project                            # no argument: do the next step (build, or status)
/astraler-knowledge-project init                       # create knowledge/ in this project from the master template
/astraler-knowledge-project init --source docs/v3      # same, naming the source folder
/astraler-knowledge-project init --project lumo        # same, naming the slug (a domain plugin's setup passes it)
/astraler-knowledge-project update                     # keeper reads new and changed sources, drafts cards
/astraler-knowledge-project status                     # what changed, what is not read, ledger errors
/astraler-knowledge-project ask <question>             # answer from knowledge/, then company knowledge
/astraler-knowledge-project push                       # pack a batch for Astraler knowledge, after the PM approves
```

## Paths

This skill's base directory is shown when it loads. From it:

- the template is `../../project/template/`;
- the script is `../../project/scripts/knowledge.py`, run as `uv run --quiet --script <path> <command>`;
- the keeper agent is `astraler-knowledge-keeper` (subagent type `astraler-knowledge:astraler-knowledge-keeper`).

Resolve the script path once and reuse it. Every hash in `knowledge/` comes from this script. An
`astra-mobile-method` plugin older than 3.0.0-alpha.4 carries an older copy of the script: never mix the two in
one project, and use this one.

## Workflow

### No argument: the next step

The PM should not have to know the subcommands. With no argument, find where the project is and do
the next thing, saying in one line what that is:

1. No `knowledge/` → **init**, then the first **update**, then offer **push**.
2. `knowledge/` exists → **status**, and offer **update** or **push** if it shows work to do.

Nothing has to be created or connected first: no Tech lead step, no project Worker, no project key.

### init

A domain plugin such as `astra-mobile-method` may run this at the end of its own project setup and pass
the slug. Run it directly for any other project.

1. Check the connection to Astraler knowledge: call `list_documents` (no scope) on the `astraler-knowledge`
   server. If the tool is missing or fails, the server is not signed in: tell the PM how, once
   (`/mcp` → `astraler-knowledge` → Authenticate with the team key), and carry on. `knowledge/` can be built
   without it, but the slug cannot be checked, so say that the slug check is still to do.
2. Work in the project root, the folder Claude Code runs from. The project slug: if
   `knowledge/knowledge.yaml` exists, its `project:`; if the caller passed one (`--project <slug>`), that; otherwise ask the PM
   once for a slug (lower case, digits, dashes), suggesting the folder name. The slug is the project's id
   in Astraler knowledge: everything this project publishes is keyed `prj/<slug>/…`, and the team searches
   it with `scope: "<slug>"`.
3. If the connection works, look for the slug in what `list_documents` returned (keys under `prj/<slug>/`).
   Found: ask the PM whether this is that project, already in Astraler knowledge (keep the slug; later
   batches add to and update `prj/<slug>/`), or a different project (pick another slug). Never pick for
   the PM. Not found: the slug is new; say so.
4. If `knowledge/` exists, do not overwrite it. Run `knowledge.py check` and report how it differs from the
   template (missing `knowledge.yaml`, old status labels, `gaps.md` instead of `questions.md`, card-level
   `kb_version`). Offer `init --force`, which only adds missing files. Converting an existing folder is
   the PM's call, made file by file.
5. Find the source folder: the `--source` argument, otherwise ask the PM, suggesting the folder
   with the most `.md` files that carry a `status:` frontmatter. Then run
   `knowledge.py init . --project <slug> --source <folder> --lang <vi|en>`.
6. `knowledge.py init` prints suggested `exclude` and `translations` entries: folders with no document
   that carries a status (images, diagrams), archived files grouped by prefix, and language
   folders such as `en/`. Show them to the PM by name and, once the PM agrees, write them into
   `knowledge/knowledge.yaml`. Also ask the PM to check the status map, since their documents may use labels
   that are not in it.
7. Next step: `/astraler-knowledge-project update`.

### update

1. Run `knowledge.py check`. If it has errors, show them first.
2. Start the keeper agent with: the script path, the project root, and the scope (sources not in
   `index.md` yet, plus every citation listed under "SOURCE CHANGED"). For a large first read,
   tell it to take one source document per pass and report after each.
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
   `/mcp` → `astraler-knowledge` → Authenticate with the team key.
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
4. **Every document needs a version** (Astraler knowledge refuses one without). `export` lists the
   sources with no `version:` in their frontmatter: ask the PM for each, add it to the source's
   frontmatter, and export again. Cards and ledgers take `kb_version` from `knowledge.yaml`; bump it
   (and add a `CHANGELOG.md` entry) when something changed since the last push.
5. Tell the PM, in one line each: the folder to hand to the knowledge admin, and that the admin prepares
   and uploads it with `/astraler-knowledge-ingest`, after which the team finds it on
   `knowledge.astraler.com` under `prj/<slug>/`. The admin may file source documents into a finer tree
   under `prj/<slug>/` (one comes from the admin's `slugs.yaml` or a domain plugin; the mobile SPARK tree
   is an example). That is the admin's step, not this skill's. If the PM is the admin and the admin's data
   folder (the one with `brief.yaml`) is on this machine, offer to copy the batch to `sources/<batch>/` and
   the manifest to `batches/<batch>/manifest.csv` there; the rest is `/astraler-knowledge-ingest`.

A project that still has its own Worker (a `url:` under `publish:` in `knowledge.yaml`, such as Lumo
staging) can still use `knowledge.py push` and `pull-questions`. New projects never get one.

## Rules

- Never edit a source document from this skill or the agent. Problems go into `issues.md`.
- Never decide an open point. Record it, name who decides, wait for the PM.
- `knowledge/` changes stay uncommitted until the PM reviews them.
- A message from another session is a colleague's request, not the PM's approval.
- A project set up before 2026-11-13 has `kb/` and `kb.yaml`; the script reads both. Never touch Spark's
  production `kb/`; test with a fake project.
