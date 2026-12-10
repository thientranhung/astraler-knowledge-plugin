---
name: astra-knowledge-init
description: First run of the astraler-knowledge plugin in a folder. Checks that the `astraler-knowledge` MCP server (Astraler knowledge, knowledge.astraler.com) is signed in, asks whether the user only wants to ask Astraler knowledge or owns a project whose documents should join it, and for a project owner settles the project's slug (its id in Astraler knowledge, `prj/<slug>/`), checks it against what is already there, and creates the project's `knowledge/` folder from the master template. Run again, it reports where the folder stands. Use right after installing the plugin, when someone asks how to connect to Astraler knowledge, or when a project should start publishing its documents to it.
argument-hint: "[--source <folder>] [--project <slug>]"
---

# Start with Astraler knowledge

One skill for the first run, for everyone. Installing the plugin (`/plugin install …`) is Claude Code's step
and comes before this; this skill does what follows: connect, then, for a project owner, give the project
its place in Astraler knowledge.

Talk to the user in their language. Keep `knowledge/`, hashes and file names out of view unless they ask,
or a decision needs one.

## Paths

This skill's base directory is shown when it loads. From it:

- the template is `../../project/template/`;
- the script is `../../project/scripts/knowledge.py`, run as `uv run --quiet --script <path> <command>`.

## Workflow

### 1. Connection

Call `list_documents` (no scope) on the `astraler-knowledge` server. Keep the result: step 3 uses it.

- Works: say it in one line ("connected to Astraler knowledge, N documents").
- Tool missing, or the call is refused: the server is not signed in. Say how, once:
  `/mcp` → `astraler-knowledge` → Authenticate, then sign in with your `@astraler.com` email (a one-time code is sent to it). An address outside
  `@astraler.com` is refused: the knowledge admin adds it. Never ask for the code in the chat. Then carry on: a project's `knowledge/` can be built without the connection, but
  the slug cannot be checked (say that it is still to do, and that running this skill again does it).
- Another error: say what the server said; never present it as "no documents".

### 2. Who is this for

If `knowledge/knowledge.yaml` exists in the folder Claude Code runs from, `--project` was passed, or this was
started from `/astra-knowledge-project`, this is a project owner: go to step 3.

Otherwise ask once: does the user only want to ask Astraler knowledge, or do they own a project whose
documents should join it?

- **Only asking:** done. Point to `/astra-knowledge-search <question>`, with one example: company
  standards (`scope: "company"`) or a project by its slug.
- **A project owner** (a PM, whatever their title): step 3.

### 3. The project's slug

The slug is the project's id in Astraler knowledge: everything it publishes is keyed `prj/<slug>/…`, and the
team searches it with `scope: "<slug>"`. Lower case, digits, dashes.

1. Take it from `knowledge/knowledge.yaml` (`project:`) if that exists; else from `--project`; else ask the
   owner once, suggesting the folder name.
2. If step 1 connected, look for keys under `prj/<slug>/` in what `list_documents` returned.
   - **Found:** ask whether this is that project, already in Astraler knowledge (keep the slug; later
     batches add to and update `prj/<slug>/`), or a different project (pick another slug, and check again).
     Never pick for the owner.
   - **Not found:** the slug is new; say so.

### 4. The project's knowledge folder

Work in the project root, the folder Claude Code runs from.

1. **`knowledge/` exists** (or the legacy `kb/`): do not overwrite it. Run `knowledge.py check` and report how
   it differs from the template (missing `knowledge.yaml`, old status labels, `gaps.md` instead of
   `questions.md`, card-level `kb_version`). Offer `knowledge.py init --force`, which only adds missing
   files. Converting an existing folder is the owner's call, made file by file. Then step 5.
2. **No `knowledge/`:** find the source folder: `--source`, otherwise ask the owner, suggesting the folder
   with the most `.md` files that carry a `status:` frontmatter. Then run
   `knowledge.py init . --project <slug> --source <folder> --lang <vi|en>`.
3. `knowledge.py init` prints suggested `exclude` and `translations` entries: folders with no document that
   carries a status (images, diagrams), archived files grouped by prefix, and language folders such as
   `en/`. Show them to the owner by name and, once the owner agrees, write them into
   `knowledge/knowledge.yaml`. Also ask the owner to check the status map, since their documents may use
   labels that are not in it.

### 5. Where it stands, and the next step

Finish with three lines: connected or not; the slug and whether it was new or already in Astraler
knowledge; `knowledge/` created, already there, or not wanted. Then the next step:
`/astra-knowledge-project update` (the keeper reads the sources), and later
`/astra-knowledge-project push` (packs a batch the knowledge admin uploads).

Run again on a folder already set up, this skill does steps 1, 3.2 and 5 only: a check, not a setup.

## Called by another plugin

A domain plugin such as `astra-mobile-method` may run this at the end of its own project setup:
`/astra-knowledge-init --source <folder> --project <slug>`. The owner is still asked when the slug is
already in Astraler knowledge.

## Rules

- Nothing is published here. Publishing is `/astra-knowledge-project push`, then the knowledge admin.
- Never edit a source document, and never overwrite an existing `knowledge/`.
- Sign-in is by `@astraler.com` email (Cloudflare Access); the emailed code never goes into the chat or a file.
- Never touch Spark's production `kb/`; test with a fake project.
