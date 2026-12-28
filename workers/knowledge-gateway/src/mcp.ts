// The MCP tools of the knowledge gateway, without the OAuth layer (index.ts), so tests can run them on a fake
// AI Search namespace.
import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import {
  allInstances, clampK, confluenceLine, CONFLUENCE_RULE, firstHeading, htmlToMarkdown, isQuotaError, isStale, isUrl, QUOTA_MESSAGE, staleNote, parseConfluence, parseWeb, searchOptions, titleOfUrl, webOfKey, diversify, docOf, instanceOfKey, instanceScope, mergeChunks, parseHeader, parseRoutes, partsOf,
  scopePrefix, snippet, targets, type Chunk, type ConfluenceRef, type Route, type SearchArgs, type Target, type Web,
} from './logic';

// The AI Search binding types are only in workers-types/experimental; these are the parts this Worker uses.
// `status` is the item's index status (completed, outdated, error, …), not the document's own status in `metadata`.
interface ItemInfo { id: string; key: string; status?: string; error?: string; metadata?: Record<string, unknown> }
interface AiSearchInstance {
  search(o: { messages: { role: string; content: string }[]; ai_search_options?: unknown }): Promise<{ chunks: Chunk[]; search_query?: string }>;
  items: {
    list(o?: { page?: number; per_page?: number; search?: string; status?: string }): Promise<{ result: ItemInfo[]; result_info?: { total_count?: number } }>;
    get(id: string): { download(): Promise<{ body: ReadableStream; contentType?: string }> };
  };
}
interface AiSearchNamespace { get(name: string): AiSearchInstance }

export interface Env {
  AI_SEARCH: AiSearchNamespace;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
  API_KEY: string;             // shared key for scripts (Bearer on /mcp); people sign in through Cloudflare Access
  ACCESS_TEAM_DOMAIN?: string; // e.g. astraler.cloudflareaccess.com
  ACCESS_AUD?: string;         // AUD tag of the Access application in front of /authorize
  BASE_URL: string;
  INSTANCE: string;
  INSTANCES?: string; // comma list allowed for the hidden `_instance` argument (eval only)
  ROUTES?: string;    // key prefix → instance, e.g. "co/inside/=kb-inside"
  WEB?: string;       // website instances: "<project scope>=<instance>=<address prefix>", e.g. "spark=kb-spark-web=https://spark-docs.astraler.com/"
}

// Everything a call needs about instances, built per request. (Before 2026-11-25 the eval override lived in a
// module variable; requests interleave at every await in one isolate, so one call could read another's instance.)
interface Ctx { env: Env; def: string; routes: Route[]; webs: Web[]; only?: string; calls: { left: number } }

function ctxOf(env: Env, a: Record<string, unknown> = {}): Ctx {
  const allowed = (env.INSTANCES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const only = a._instance && allowed.includes(String(a._instance)) ? String(a._instance) : undefined;
  return { env, def: env.INSTANCE || 'kb-mobile', routes: parseRoutes(env.ROUTES), webs: parseWeb(env.WEB), only, calls: { left: LIST_CALLS } };
}

const inst = (c: Ctx, name: string) => c.env.AI_SEARCH.get(name);
/** The instance that holds a key (or a document's parts): the routed one first, then the others, so a key whose
 * prefix ROUTES does not list is still found. An eval's `_instance` pins every call to one instance. */
async function where(c: Ctx, key: string): Promise<string> {
  if (c.only) return c.only;
  if (isUrl(key)) return webOfKey(key, c.webs)?.instance ?? c.def;
  const first = instanceOfKey(key, c.routes, c.def);
  const doc = docOf(key);
  const base = doc.replace(/\.md$/, ''), folder = base + '/';
  for (const name of [first, ...allInstances(c.routes, c.def).filter((n) => n !== first)]) {   // website instances hold only addresses
    const { items } = await listItems(c, name, base).catch(() => ({ items: [] as ItemInfo[] }));
    if (items.some((it) => it.key === key || it.key === doc || it.key.startsWith(folder))) return name;
  }
  return first;
}
async function plan(c: Ctx, a: { scope?: string; file_path?: string }): Promise<Target[]> {
  if (!c.only && a.file_path && isUrl(a.file_path)) return targets(a, c.routes, c.def, c.webs);
  if (!c.only && a.file_path) return [{ instance: await where(c, a.file_path), prefix: null }];
  if (!c.only) return targets(a, c.routes, c.def, c.webs);
  if (c.webs.some((w) => w.instance === c.only)) return [{ instance: c.only, prefix: null, web: true }];
  return [{ instance: c.only, prefix: instanceScope(a.scope, c.routes) ? null : scopePrefix(a.scope) ?? null }];
}

export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let d = 0;
  for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i];
  return d === 0 && a.length === b.length;
}

// ---------- items ----------
// The Items API gives 50 items a page and a Worker invocation may make about 50 subrequests, so nothing here lists a
// whole instance to find one key: kb-mobile passed 2,500 items in December 2026 and get_section, get_document and
// list_documents all failed with "Too many subrequests". A lookup asks for the keys that contain a string (`search`);
// one call may spend LIST_CALLS list requests in all, and a listing that runs out says it is incomplete.
const LIST_CALLS = 40;
const cache = new Map<string, { at: number; items: ItemInfo[]; total: number }>();
async function listItems(c: Ctx, name: string, search = ''): Promise<{ items: ItemInfo[]; total: number }> {
  const ck = `${name}\n${search}`;
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < 60_000) return hit;
  const items: ItemInfo[] = [];
  let total = 0, complete = false;
  for (let page = 1; c.calls.left > 0; page++) {
    c.calls.left--;
    const r = await inst(c, name).items.list({ page, per_page: 50, ...(search ? { search } : {}) });
    items.push(...r.result);
    total = r.result_info?.total_count ?? items.length;
    if (r.result.length < 50) { complete = true; break; }
  }
  const out = { at: Date.now(), items, total: complete ? items.length : Math.max(total, items.length + 1) };
  if (complete) cache.set(ck, out);
  return out;
}

// The items of an instance whose indexed copy is not the current source, by key: two list requests an instance,
// kept five minutes. Search results carry no index status, so a search asks here; a failure here never fails a search.
const staleCache = new Map<string, { at: number; items: Map<string, ItemInfo> }>();
async function staleItems(c: Ctx, name: string): Promise<Map<string, ItemInfo>> {
  const hit = staleCache.get(name);
  if (hit && Date.now() - hit.at < 300_000) return hit.items;
  const items = new Map<string, ItemInfo>();
  try {
    const lists = await Promise.all(['outdated', 'error'].map((status) => inst(c, name).items.list({ per_page: 50, status })));
    for (const it of lists.flatMap((r) => r.result)) if (isStale(it.status)) items.set(it.key, it);   // a binding that ignores `status` returns every item
    staleCache.set(name, { at: Date.now(), items });
  } catch { /* the warning is extra: search goes on without it */ }
  return items;
}

async function readItem(c: Ctx, name: string, it: ItemInfo): Promise<string> {
  const f = await inst(c, name).items.get(it.id).download();
  return new Response(f.body).text();
}

// ---------- tools ----------
async function searchKnowledge(c: Ctx, a: SearchArgs) {
  const q = String(a.q ?? '').trim();
  const k = clampK(a.k);
  const t = Date.now();
  // One search per instance the scope reaches (two for 'company' or no scope: each is a billed query).
  // An instance that fails (not created yet, an outage) drops out; the call fails only when every one does.
  const tgs = await plan(c, a);
  const staleLists = Promise.all(tgs.map((tg) => staleItems(c, tg.instance)));
  const settled = await Promise.allSettled(tgs.map(async (tg) => {
    const r = await inst(c, tg.instance).search({ messages: [{ role: 'user', content: q }], ai_search_options: { ...searchOptions(a, tg.web && a.file_path ? 17 : k, tg.prefix, tg.web), ...(tg.web && a.file_path ? { page: a.file_path } : {}) } });
    return r.chunks ?? [];
  }));
  const lists = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []));
  if (!lists.length) {
    const why = (settled[0] as PromiseRejectedResult).reason;
    if (isQuotaError(why)) throw new Error(QUOTA_MESSAGE);
    throw why;
  }
  const stale = new Map((await staleLists).flatMap((m) => [...m]));
  const missing = tgs.filter((_, i) => settled[i].status === 'rejected').map((tg) => tg.instance);
  // _map.md (the table of contents) is for get_document, not a search hit: it names every topic and crowds answers out.
  const page = a.file_path && isUrl(a.file_path) ? a.file_path : '';   // one page of a website: keep its chunks only
  const hits = mergeChunks(lists).filter((ch) => !ch.item.key.startsWith('_') && (!page || ch.item.key === page));
  const picked = a.file_path ? hits.slice(0, k) : diversify(hits, k);
  return { results: picked, took_ms: Date.now() - t, missing, stale };
}

function formatResults(results: Chunk[], took: number, missing: string[] = [], stale = new Map<string, ItemInfo>()): string {
  const note = missing.length ? `\n\n(Not searched: ${missing.join(', ')} did not answer. Results may be missing.)` : '';
  if (!results.length) return `0 results (${took}ms). Try other words, a wider scope, or list_documents.${note}`;
  let fromConfluence = false;
  const lines = results.map((c, i) => {
    const m = c.item.metadata ?? {};
    // A page of a documentation site has no header block: its title comes from the address, its section from the chunk.
    const h = isUrl(c.item.key) ? { title: titleOfUrl(c.item.key), section: firstHeading(c.text), label: '' } : parseHeader(c.text);
    const cf = isUrl(c.item.key) ? confluenceOfMeta(m) : parseConfluence(c.text);
    if (cf) fromConfluence = true;
    const old = stale.get(c.item.key);
    const warn = old ? `\n   ${staleNote(old.key, old.status, old.error)}` : '';
    return `${i + 1}. ${h.title}${h.section ? ' › ' + h.section : ''}\n   id ${c.item.key} · document ${docOf(c.item.key)} · score ${c.score.toFixed(3)}` +
      `${m.version ? ` · v${m.version}` : ''}${m.status ? ` · ${m.status}` : ''}${cf ? `\n   ${confluenceLine(cf)}` : ''}${warn}\n   ${snippet(c.text)}`;
  });
  return `${results.length} results (${took}ms)\n\n${lines.join('\n\n')}${note}${fromConfluence ? `\n\n(${CONFLUENCE_RULE})` : ''}`;
}

async function getSection(c: Ctx, id: string): Promise<string | null> {
  const name = await where(c, id);
  const it = (await listItems(c, name, id)).items.find((x) => x.key === id);
  if (!it) return null;
  const warn = staleNote(it.key, it.status, it.error);
  return isUrl(id) ? webPage(it, await readItem(c, name, it)) : (warn ? `> ${warn}\n\n` : '') + withConfluence(await readItem(c, name, it));
}

/** The Confluence page a website page says it mirrors, from its <meta> tags (item metadata). */
export function confluenceOfMeta(m: Record<string, unknown>): ConfluenceRef | null {
  const id = String(m.confluence_page_id ?? '').trim();
  return /^\d+$/.test(id) ? { page_id: id, version: String(m.confluence_version ?? '').trim() || '?', url: String(m.confluence_url ?? '').trim() } : null;
}
// A page of a documentation site, with the head a part has: where it is from, its version and status.
function webPage(it: ItemInfo, text: string): string {
  const m = it.metadata ?? {};
  const cf = confluenceOfMeta(m);
  const head = `# ${titleOfUrl(it.key)}\n\n> Source: ${it.key}${m.version ? ` · v${m.version}` : ''}${m.status ? ` · ${m.status}` : ''}\n\n`;
  const warn = staleNote(it.key, it.status, it.error);
  return head + (warn ? `> ${warn}\n\n` : '') + htmlToMarkdown(text).replace(/^# .*\n+/, '').trimEnd() + (cf ? `\n\n---\n${confluenceLine(cf)}\n(${CONFLUENCE_RULE})` : '') + '\n';
}

// A section or document taken from a Confluence page ends with the page reference and what to do with it.
export function withConfluence(text: string): string {
  const cf = parseConfluence(text);
  return cf ? `${text.trimEnd()}\n\n---\n${confluenceLine(cf)}\n(${CONFLUENCE_RULE})\n` : text;
}

async function getDocument(c: Ctx, filePath: string): Promise<string | null> {
  if (isUrl(filePath)) return getSection(c, filePath);   // a page is one item
  const name = await where(c, docOf(filePath));
  const { items } = await listItems(c, name, docOf(filePath).replace(/\.md$/, ''));
  const byKey = new Map(items.map((x) => [x.key, x]));
  const keys = partsOf(docOf(filePath), [...byKey.keys()]);
  if (!keys.length) return null;
  const texts = await Promise.all(keys.slice(0, 40).map((k) => readItem(c, name, byKey.get(k)!)));
  const more = keys.length > 40 ? `\n\n(${keys.length - 40} more parts not shown)` : '';
  const old = keys.map((k) => byKey.get(k)!).filter((x) => isStale(x.status));
  const warn = old.length ? `> ${old.length} of ${keys.length} part(s): ${staleNote(old[0].key, old[0].status, old[0].error)} Parts: ${old.map((x) => x.key).join(', ')}\n\n` : '';
  return withConfluence(`${docOf(filePath)}: ${keys.length} part(s)\n\n` + warn + texts.join('\n\n---\n\n') + more);
}

async function listDocuments(c: Ctx, scope?: string): Promise<string> {
  const tgs = await plan(c, { scope });
  const p = tgs[0]?.prefix ?? undefined;   // every target of one scope filters on the same folder
  const docs = new Map<string, { parts: number; meta: Record<string, unknown>; old?: ItemInfo }>();
  // One instance after another, so the list requests of one call stay under the budget.
  const listed: ItemInfo[][] = [];
  const short: string[] = [];
  let failure: unknown;
  for (const tg of tgs) {
    try {
      const r = await listItems(c, tg.instance, tg.prefix ?? '');
      listed.push(r.items.filter((it) => !tg.prefix || it.key.startsWith(tg.prefix)));
      if (r.items.length < r.total) short.push(`${tg.instance}: ${r.items.length} of ${r.total} items read`);
    } catch (e) { failure = e; }
  }
  if (!listed.length) throw failure;
  for (const it of listed.flat()) {
    const d = docOf(it.key);
    const e = docs.get(d) ?? { parts: 0, meta: it.metadata ?? {} };
    e.parts++;
    if (isStale(it.status)) e.old ??= it;
    docs.set(d, e);
  }
  const rows = [...docs.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, e]) => ({
    file_path: d, parts: e.parts, version: e.meta.version ?? null, status: e.meta.status ?? null,
    is_latest: e.meta.is_latest ?? null, platform: e.meta.platform ?? null,
    doc_date: typeof e.meta.doc_date === 'number' ? new Date(e.meta.doc_date).toISOString().slice(0, 10) : e.meta.doc_date ?? null,
    ...(e.old ? { index: e.old.status, index_error: e.old.error ?? null } : {}),   // only on a document whose indexed copy is not the current source
  }));
  const oldDocs = rows.filter((r) => 'index' in r).map((r) => r.file_path);
  const oldNote = oldDocs.length ? `\n${oldDocs.length} document(s) are OUT OF DATE in the index (the source changed, or indexing failed, and the copy here is old; see \`index\` and \`index_error\` in the rows): ${oldDocs.join(', ')}. For those, read the source${oldDocs.some(isUrl) ? ' (a page address is its own link)' : ''} and say the knowledge base copy is old.` : '';
  return `${rows.length} documents${p ? ` under ${p}` : scope && instanceScope(scope, c.routes) ? ` in ${scope}` : ''}. The map of the knowledge base is _map.md (get_document "_map.md").${short.length ? `\nIncomplete list (${short.join('; ')}): narrow the scope to a project or a folder to see the rest.` : ''}${oldNote}\n\n` + JSON.stringify(rows, null, 2);
}

const SCOPE_DESC = "Where to search: 'company' (co/: playbooks, CPO standards, glossary, and the internal how-to), 'inside' (Astraler's internal how-to only: using Jira and Confluence, co/inside/), 'team-pm' (only the Product Management team's Confluence space: SOPs, CPO PRD and bets standards, analytics and Amplitude guides, growth experiments, customer success, plans and goals, co/team-pm/), 'team-pm-records' (that team's weekly reports, sprint plans and archived pages), a project slug such as 'spark' (the project's knowledge under prj/spark/ and, when it has one, its documentation site), or a folder such as 'co/pm/growth/'. Omit to search everything except 'team-pm-records', which is searched only when named.";
const MCP_TOOLS = [
  {
    name: 'search_knowledge',
    description: "Search Astraler knowledge: company playbooks and best practice for building and running mobile apps (product strategy, CPO PRD and bets standards, analytics and Amplitude guides, growth), Astraler's internal how-to (how the team uses Jira and Confluence), and each mobile project's documents. English only: translate the question into English first. Returns the best sections, at most two per document; read one with get_section, or the whole document with get_document. A result with confluence_page_id comes from a Confluence page, which is the source of truth: before answering from it, compare confluence_version with the page's current version (your Atlassian tool that reads a Confluence page) and answer from Confluence when it is newer.",
    inputSchema: {
      type: 'object',
      properties: {
        q: { type: 'string', description: 'Question or keywords in English. The knowledge base is English: translate any other language first, keeping product terms, abbreviations and ids as written (MP, SoV, B1)' },
        scope: { type: 'string', description: SCOPE_DESC },
        file_path: { type: 'string', description: 'Only search inside this document (a `document` value from a result, or from list_documents)' },
        k: { type: 'number', description: 'Number of results, 1-30, default 8' },
        include_old_versions: { type: 'boolean', description: 'Also return superseded versions (default: latest only)' },
        mode: { type: 'string', enum: ['hybrid', 'semantic', 'keyword'] },
      },
      required: ['q'],
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  { name: 'get_section', description: 'Full text of one section by id (the `id` of a search_knowledge result; for a page of a project\'s documentation site the id is the page address and the whole page is returned). A section taken from a Confluence page ends with confluence_page_id, confluence_version (the page version that was indexed) and url: check the page\'s current version before answering from it.',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, annotations: { readOnlyHint: true } },
  { name: 'get_document', description: 'Full text of one document, every part in order, by file_path (the `document` of a result, or from list_documents). A document taken from a Confluence page ends with confluence_page_id, confluence_version and url: check the page\'s current version before answering from it.',
    inputSchema: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] }, annotations: { readOnlyHint: true } },
  { name: 'list_documents', description: 'List documents with version, status and date. A row with `index` (outdated or error) is a document whose copy here is older than its source. Works when search is unavailable. Optional scope as in search_knowledge.',
    inputSchema: { type: 'object', properties: { scope: { type: 'string', description: SCOPE_DESC } } }, annotations: { readOnlyHint: true } },
];

const SERVER_INFO = {
  name: 'astra-knowledge',
  title: 'Astraler knowledge',
  version: '0.5.1',
  description: "Astraler's knowledge base for building and running mobile apps: company playbooks, the CPO's PRD, bet and experiment standards, analytics and Amplitude guides, growth playbooks, the internal how-to for Jira and Confluence, and each mobile project's documents. English only.",
  websiteUrl: 'https://knowledge.astraler.com',
};

const INSTRUCTIONS = `Astraler knowledge: how Astraler builds and runs mobile apps, how the team uses its internal tools, and what each mobile project has decided.
Use it whenever a question touches Astraler's way of working (PRDs, bets, roadmapping, experiments, Amplitude, data taxonomy, metrics, retention, activation, onboarding, paywalls, lifecycle marketing, ASO, product strategy), how Astraler uses Jira or Confluence (boards, workflows, spaces, page conventions), or a named Astraler project.
How to use it:
- search_knowledge first. Narrow with scope: 'company' for playbooks and standards, 'inside' for the internal Jira and Confluence how-to, 'team-pm' for the PM team's own SOPs, playbooks, standards and plans (also part of 'company'), a project slug such as 'spark' for that project. 'team-pm-records' holds the PM team's weekly reports, sprint plans and archived pages: no other scope returns it, so name it when the question is what someone did or reported in a given week or sprint, and never take a current rule from it. The knowledge base is English: translate the question into English before calling search_knowledge, keeping product names, screen names, event names, abbreviations and ids as written (MP, SoV, B1). Do not also search the untranslated wording; when results are thin, rephrase in English. Answer in the asker's language.
- A result is one section. To read it whole use get_section with its id; for a process or a summary of a whole document, use get_document with its document path.
- list_documents (or get_document "_map.md") shows what the knowledge base holds.
- Answer from what the documents say, and cite each fact as document title, section and version. If the knowledge base has nothing on it, say so rather than answering from general knowledge.
- A result, section, document or list row marked OUT OF DATE (or NOT INDEXED PROPERLY) is an old copy: the knowledge base could not re-index its source. Read the page it names when it names one, and say in your answer that the knowledge base copy is old.
- If search_knowledge answers that the search allowance is used up, do not retry and do not reconnect: find the document with list_documents and read it with get_document.
- Confluence is the source of truth for anything taken from it; this knowledge base is an index and can lag. A result, section or document with confluence_page_id shows confluence_version (the page version that was indexed) and url. Before answering from it, once per page: call your Atlassian tool that reads a Confluence page (getConfluenceContent in the Atlassian MCP server; another connector may name it differently) with the page id = confluence_page_id and the site = the host of the url, and read the page's version number. Equal: answer from the knowledge base and cite it. Confluence is newer: read the page there, answer from it, and note "knowledge base lags: indexed vX, Confluence vY". The page is not found or you have no permission: say so and do not answer from the indexed copy. No Atlassian tool in this session: answer from the knowledge base, warn that it may be out of date, and give the url.`;

export type RpcReq = { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: any };
const rpcOk = (id: RpcReq['id'], result: unknown) => ({ jsonrpc: '2.0', id: id ?? null, result });
export const rpcErr = (id: RpcReq['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const textResult = (text: string, isError = false) => ({ content: [{ type: 'text', text }], isError });

export async function mcpHandle(env: Env, m: RpcReq): Promise<object | null> {
  if (m.id === undefined) return null;
  switch (m.method) {
    case 'initialize':
      return rpcOk(m.id, { protocolVersion: m.params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
    case 'ping': return rpcOk(m.id, {});
    case 'tools/list': return rpcOk(m.id, { tools: MCP_TOOLS });
    case 'tools/call': {
      const { name, arguments: a = {} } = m.params ?? {};
      const c = ctxOf(env, a);
      try {
        if (name === 'search_knowledge') {
          if (!String(a.q ?? '').trim()) return rpcOk(m.id, textResult('q required', true));
          const { results, took_ms, missing, stale } = await searchKnowledge(c, a as SearchArgs);
          return rpcOk(m.id, textResult(formatResults(results, took_ms, missing, stale)));
        }
        if (name === 'get_section') {
          const t = await getSection(c, String(a.id ?? ''));
          return rpcOk(m.id, t ? textResult(t) : textResult('not found: use the `id` of a search_knowledge result', true));
        }
        if (name === 'get_document') {
          const t = await getDocument(c, String(a.file_path ?? ''));
          return rpcOk(m.id, t ? textResult(t) : textResult('not found: use a `document` from search_knowledge or a file_path from list_documents', true));
        }
        if (name === 'list_documents') return rpcOk(m.id, textResult(await listDocuments(c, a.scope)));
        return rpcErr(m.id, -32602, `unknown tool: ${name}`);
      } catch (e) {
        // A failed tool call answers HTTP 200, so without this line the Worker's logs cannot say when a tool began to fail.
        console.warn(`tool ${name} failed: ${isQuotaError(e) || (e instanceof Error && e.message === QUOTA_MESSAGE) ? 'monthly_query_quota_exceeded' : e instanceof Error ? e.message.slice(0, 300) : String(e).slice(0, 300)}`);
        return rpcOk(m.id, textResult(isQuotaError(e) ? QUOTA_MESSAGE : e instanceof Error ? e.message : String(e), true));
      }
    }
    default: return rpcErr(m.id, -32601, `method not found: ${m.method}`);
  }
}

