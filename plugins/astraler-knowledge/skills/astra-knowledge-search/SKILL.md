---
name: astra-knowledge-search
description: Ask Astraler knowledge, the company's one knowledge base. Facts about the project you are working on (a rule, a price, a screen, a data field, a decision, what is still open) come from that project's knowledge; how Astraler works (standards, playbooks, frameworks, how to read a metric) comes from company knowledge. The answer keeps the two apart, cites each source, and says how settled it is (draft, in review, final). Use when anyone on the team (PM, developer, designer, backend, QA) asks a question rather than asking for a document, "theo playbook thì…", "đội mình làm X thế nào", "dự án này đã chốt gì về…", "what does the team have on…".
argument-hint: "<question>"
---

# Ask Astraler knowledge

> One knowledge base, read over MCP: the server `astraler-knowledge` (`https://knowledge.astraler.com/mcp`).
> It has two parts, told apart by `scope`:
>
> - **Company knowledge** (`scope: "company"`, keys under `co/`): how Astraler works. Standards, playbooks,
>   frameworks, glossary, and the internal how-to.
>   - **Internal how-to** (`scope: "inside"`, keys under `co/inside/`): how the team uses Jira
>     and Confluence (workspaces, groups and permissions, boards, page conventions). Also part of `company`.
>   - **Team PM** (`scope: "team-pm"`, keys under `co/team-pm/`): the Product Management team's Confluence space.
>     SOPs, the PRD and bets standards, analytics and Amplitude guides, growth experiments, customer success, plans
>     and goals. Also part of `company`; it replaced the older copies under `co/pm/` (2026-12-28).
>   - **Team PM records** (`scope: "team-pm-records"`, keys under `co/team-pm-records/`): weekly reports, sprint
>     plans and archived pages. No other scope returns them. They say what was done or believed at the time: give
>     the date, and never take a current rule from them.
> - **A project's knowledge** (`scope: "<slug>"`, keys under `prj/<slug>/`): what is true about one project.
>   Its documents, decisions, open points, the owner's answers.
>
> Name them in full in the answer, in the asker's language ("kiến thức chung của Astraler", "kiến thức của dự
> án <name>"). Keep the team's terms (PRD, sprint, retention…) as they are.

Read-only. This skill never adds to or changes Astraler knowledge.

## Usage

```
/astra-knowledge-search $ARGUMENTS
```

## 1. Which part answers

- **About the project** (a rule, a number, a screen, a field, a decision, what is open): the project's knowledge.
- **About how to work** (how to write, measure, decide; a standard; a playbook): company knowledge.
- **About using Jira or Confluence at Astraler** (create a space, a group, a board; page rules): `scope: "inside"`.
  `company` also covers it, at the cost of a second search.
- **About the PM team's own process, standards or plans:** `scope: "team-pm"`. **What someone on that team did or
  reported in a given week or sprint:** `scope: "team-pm-records"`.
- **Both, or unclear** ("how should we measure Lumo's trial?"): ask both. Method from company knowledge, facts
  from the project's knowledge.

Never answer a fact about the project from company knowledge, and never present one project's documents as
the company's standard. Project facts win over company guidance when the question is about that project.

**The project slug.** Read `project:` in `knowledge/knowledge.yaml` in the working folder (`kb/kb.yaml` in a
project set up before 2026-11-13). No such file: ask the asker once which project they mean, and reuse the
answer for the rest of the session. Never pick a project for them. `list_documents` shows which projects exist.

## 2. Search

Astraler knowledge is English only (admin's decision, 2026-11-19). **Always search in English:** translate a
question in any other language yourself before calling `search_knowledge`, keeping product names, screen names,
event names, abbreviations and ids as they are ("Slideshow banner trên Discover do ai cấu hình" → "who configures
the Discover Slideshow banners"; "MP là gì" → "what is MP"). Do not run the untranslated wording as well. When
the English results are thin, rephrase in English (fewer words, a synonym, the term alone). Answer in the
asker's language.

- **The project's own folder first, when it is there.** If the working folder has `knowledge/` (`kb/` in an
  older project; cards,
  `decisions.md`, `open.md`, `answers.md`, `issues.md`), read it before the server: it is the freshest copy,
  drafts included. Follow `/astra-knowledge-project` § ask for citing, maturity and stale sections.
- **The server.** The tools belong to the MCP server `astraler-knowledge`. They may be named
  `mcp__plugin_astraler-knowledge_astraler-knowledge__…` and may be deferred; look them up before deciding
  the server is missing.

| Tool | Arguments | Use |
|---|---|---|
| `search_knowledge` | `q` (required); `scope`: `company`, `inside`, `team-pm`, `team-pm-records`, a project slug, or a folder such as `co/team-pm/growth/` (omit to search everything but `team-pm-records`); `file_path` to search inside one document; `k` 1–30, default 8; `include_old_versions` (default: latest only); `mode`: `hybrid`, `semantic` or `keyword` | First call. Returns the best sections, at most two per document |
| `get_section` | `id` (the `id` of a result) | A snippet is cut off, or the exact wording matters |
| `get_document` | `file_path` (the `document` of a result) | A process, or a summary of a whole document. `get_document "_map.md"` is the table of contents |
| `list_documents` | `scope` (optional) | What is indexed, with version, status and date. Do not assume a fixed list |

A result is text, one block per section: title and section, then `id … · document … · score … · v<version> ·
<status>`, then a snippet. Version and status appear only when the document carries them.

Do not answer from memory or from general knowledge: if Astraler knowledge does not say it, it is not a fact.

## 3. Answer

In the asker's language, in two labelled parts, each line with its source:

```
Về dự án <name> (kiến thức của dự án):
- <fact> — <document › section, version, status>. <open point or issue that touches it>

Theo cách làm của Astraler (kiến thức chung):
- <method> — <document › section, version>
```

Leave out a part that has nothing. For every fact say what the result itself carries, never a guess:

- **Which part** it came from, and which project.
- **Status**: lead with `final`. `draft` and `review` are shown with their label, never as settled: "the PRD
  draft says X" is not "X is required". `superseded` is named as superseded and not used as the answer. A
  result with no status: say "status not stated".
- **Version**, when the result shows one. Old versions come back only with `include_old_versions`; use it
  when the asker asks what changed or what the earlier version said.
- **Source**: the document and section, plus the ticket id when the text names one.

A number marked provisional stays provisional. Two sources that disagree: show both, say they disagree, do
not pick. An open point: name who decides.

A project can also have its documentation site indexed as it is (loaded again after each deploy of the site). Searching with the project's slug covers both. A result from the site has the page
address as its `id` and `document` (`https://…`), the site's docs version and the page's status; `get_section` or
`get_document` with that address returns the whole page. Cite it as the page title with its address. Such a page
may carry the Confluence line too: the check below applies.

The key of a project result says what it is: `prj/<slug>/kn/…` is a knowledge card or a ledger (decisions,
open points, answers), checked against the sources by the project's owner; `prj/<slug>/src/…` is a source
document as written. Prefer `kn/` results. When an answer rests on a `src/` result alone, say it comes
straight from the source document and was not checked against the rest of the project's knowledge.

### A result that comes from Confluence: check it is current

Confluence is the source of truth; Astraler knowledge is an index of it and can lag. A result taken from a
Confluence page shows `confluence_page_id`, `confluence_version` (the page version that was indexed) and `url`
under its title; `get_section` and `get_document` show the same line at the end. Before answering from such a
result, once per page id in an answer:

1. Call `getConfluenceContent` on whichever Atlassian MCP server the session has (`cloudId`: the host of the
   `url`, `contentId`: the `confluence_page_id`; no `detail`: the default summary is enough) and read
   `metadata.version.number`.
2. **Same number:** answer from Astraler knowledge and cite it as usual.
3. **Confluence is newer:** read the page there (`detail: "full"`, `content_format: "markdown"`; for a long page,
   `detail: "outline"` first, then the part the question is about). Answer from the page as it is now, cite the
   page and its version, and add one line: "Astraler knowledge lags: indexed v<X>, Confluence v<Y>".
4. **The page is not found, or the call is refused for lack of permission:** say which, and do not answer from
   the indexed copy: a deleted page is no longer a source.
5. **No Atlassian tool in the session, or it is not signed in:** answer from Astraler knowledge, say the answer
   was not checked against Confluence and may be out of date, and give the `url`.

Compare with the number in `confluence_version`, not with a version written in the page title. Never write to
Confluence from this skill.

## 4. Nothing found

- **Project question, nothing in the project's knowledge:** say so plainly. If the working folder has
  `knowledge/` (or the older `kb/`), add a row to its `questions.md` (date, asker, channel `session`, why it could not be
  answered), as `/astra-knowledge-project` § ask step 5 does; the project's owner reads that list.
  Otherwise write a short question the asker can send to the project's owner: what they need, why it matters
  for their work, and what was found nearby. Do not promise an answer time.
- **How-to, nothing in company knowledge:** say Astraler has no document for it, then answer from general
  practice, labelled as such. Documents are added by the knowledge admin (`/astra-knowledge-ingest`); if
  the asker has one that belongs there, name it.

## Errors

Say what the server said and never present an error as "no results".

- **Not signed in, or access refused:** say it once, with how: `/mcp` → `astraler-knowledge` → Authenticate,
  then sign in with your `@astraler.com` email (a one-time code is sent to it); `/astra-knowledge-init` checks it. Never ask the asker to
  paste the emailed code into the chat.
- **Another server with the same tool names.** An older plugin install may still bring the old knowledge
  server (`astra-mobile-knowledge`, `pm.kb.astraler.com`) with the same tool names. That server was deleted
  on 2026-11-15, so it only fails. This skill uses only `astraler-knowledge`. Do not try another server to
  get around an error; suggest removing the old plugin or server instead.

**When not to use:** to build or update a project's knowledge, `/astra-knowledge-project`. To load
documents into Astraler knowledge, `/astra-knowledge-ingest` (knowledge admin only). A domain plugin such
as `astra-mobile-method` may add its own skills on top of this one (audits against a playbook, what to do
next).
