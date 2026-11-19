// Astraler knowledge gateway: the one MCP endpoint clients use. Cloudflare AI Search (namespace `astraler`,
// instance `kb-mobile`) does ingest, chunking, embedding and search; this Worker decides scope, keeps one
// long document from filling every result, returns whole documents, and signs clients in.
// It keeps the tool names of the old PM knowledge base Worker (search_knowledge, get_section, get_document,
// list_documents), so the plugins switch by changing a URL. Design: docs/proposals/mot-kho-kien-thuc.md.
import { OAuthProvider, AuthorizationError, CimdFetchError, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { buildFilters, clampK, diversify, docOf, parseHeader, partsOf, scopePrefix, snippet, type Chunk, type SearchArgs } from './logic';

// The AI Search binding types are only in workers-types/experimental; these are the parts this Worker uses.
interface ItemInfo { id: string; key: string; status?: string; metadata?: Record<string, unknown> }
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
  API_KEY: string;
  BASE_URL: string;
  INSTANCE: string;
  INSTANCES?: string; // comma list allowed for the hidden `_instance` argument (eval only)
}

let override: string | undefined; // set per request from `_instance` (eval only); Workers handle one request per isolate turn
const inst = (env: Env) => env.AI_SEARCH.get(override || env.INSTANCE || 'kb-mobile');

async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
  const u = new Uint8Array(x), v = new Uint8Array(y);
  let d = 0;
  for (let i = 0; i < u.length; i++) d |= u[i] ^ v[i];
  return d === 0 && a.length === b.length;
}

// ---------- items: listed once a minute per isolate ----------
let cache: { at: number; items: ItemInfo[] } | undefined;
async function allItems(env: Env): Promise<ItemInfo[]> {
  if (cache && Date.now() - cache.at < 60_000) return cache.items;
  const items: ItemInfo[] = [];
  for (let page = 1; page <= 200; page++) {
    const r = await inst(env).items.list({ page, per_page: 50 });
    items.push(...r.result);
    if (r.result.length < 50) break;
  }
  cache = { at: Date.now(), items };
  return items;
}

async function readItem(env: Env, it: ItemInfo): Promise<string> {
  const f = await inst(env).items.get(it.id).download();
  return new Response(f.body).text();
}

// ---------- tools ----------
async function searchKnowledge(env: Env, a: SearchArgs) {
  const q = String(a.q ?? '').trim();
  const k = clampK(a.k);
  const retrieval: Record<string, unknown> = { filters: buildFilters(a), max_num_results: Math.min(50, k * 3), match_threshold: 0.3, keyword_match_mode: 'or' };
  if (a.mode === 'semantic') retrieval.retrieval_type = 'vector';
  if (a.mode === 'keyword') { retrieval.retrieval_type = 'keyword'; retrieval.keyword_match_mode = 'or'; }
  const t = Date.now();
  const r = await inst(env).search({ messages: [{ role: 'user', content: q }], ai_search_options: { retrieval } });
  // _map.md (the table of contents) is for get_document, not a search hit: it names every topic and crowds answers out.
  const hits = (r.chunks ?? []).filter((c) => !c.item.key.startsWith('_'));
  const picked = a.file_path ? hits.slice(0, k) : diversify(hits, k);
  return { results: picked, took_ms: Date.now() - t };
}

function formatResults(results: Chunk[], took: number): string {
  if (!results.length) return `0 results (${took}ms). Try other words, a wider scope, or list_documents.`;
  const lines = results.map((c, i) => {
    const h = parseHeader(c.text);
    const m = c.item.metadata ?? {};
    return `${i + 1}. ${h.title}${h.section ? ' › ' + h.section : ''}\n   id ${c.item.key} · document ${docOf(c.item.key)} · score ${c.score.toFixed(3)}` +
      `${m.version ? ` · v${m.version}` : ''}${m.status ? ` · ${m.status}` : ''}\n   ${snippet(c.text)}`;
  });
  return `${results.length} results (${took}ms)\n\n${lines.join('\n\n')}`;
}

async function getSection(env: Env, id: string): Promise<string | null> {
  const it = (await allItems(env)).find((x) => x.key === id);
  return it ? readItem(env, it) : null;
}

async function getDocument(env: Env, filePath: string): Promise<string | null> {
  const items = await allItems(env);
  const byKey = new Map(items.map((x) => [x.key, x]));
  const keys = partsOf(docOf(filePath), [...byKey.keys()]);
  if (!keys.length) return null;
  const texts = await Promise.all(keys.slice(0, 40).map((k) => readItem(env, byKey.get(k)!)));
  const more = keys.length > 40 ? `\n\n(${keys.length - 40} more parts not shown)` : '';
  return `${docOf(filePath)}: ${keys.length} part(s)\n\n` + texts.join('\n\n---\n\n') + more;
}

async function listDocuments(env: Env, scope?: string): Promise<string> {
  const p = scopePrefix(scope);
  const docs = new Map<string, { parts: number; meta: Record<string, unknown> }>();
  for (const it of await allItems(env)) {
    if (p && !it.key.startsWith(p)) continue;
    const d = docOf(it.key);
    const e = docs.get(d) ?? { parts: 0, meta: it.metadata ?? {} };
    e.parts++;
    docs.set(d, e);
  }
  const rows = [...docs.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([d, e]) => ({
    file_path: d, parts: e.parts, version: e.meta.version ?? null, status: e.meta.status ?? null,
    is_latest: e.meta.is_latest ?? null, platform: e.meta.platform ?? null,
    doc_date: typeof e.meta.doc_date === 'number' ? new Date(e.meta.doc_date).toISOString().slice(0, 10) : e.meta.doc_date ?? null,
  }));
  return `${rows.length} documents${p ? ` under ${p}` : ''}. The map of the knowledge base is _map.md (get_document "_map.md").\n\n` + JSON.stringify(rows, null, 2);
}

const SCOPE_DESC = "Where to search: 'company' (co/: playbooks, CPO standards, glossary), a project slug such as 'spark' (prj/spark/), or a folder such as 'co/pm/growth/'. Omit to search everything.";
const MCP_TOOLS = [
  {
    name: 'search_knowledge',
    description: "Search Astraler knowledge: company playbooks and best practice for building and running mobile apps (product strategy, CPO PRD and bets standards, analytics and Amplitude guides, growth), and each mobile project's documents. English only: translate the question into English first. Returns the best sections, at most two per document; read one with get_section, or the whole document with get_document.",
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
  { name: 'get_section', description: 'Full text of one section by id (the `id` of a search_knowledge result).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, annotations: { readOnlyHint: true } },
  { name: 'get_document', description: 'Full text of one document, every part in order, by file_path (the `document` of a result, or from list_documents).',
    inputSchema: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] }, annotations: { readOnlyHint: true } },
  { name: 'list_documents', description: 'List documents with version, status and date. Optional scope as in search_knowledge.',
    inputSchema: { type: 'object', properties: { scope: { type: 'string', description: SCOPE_DESC } } }, annotations: { readOnlyHint: true } },
];

const SERVER_INFO = {
  name: 'astra-knowledge',
  title: 'Astraler knowledge',
  version: '0.2.0',
  description: "Astraler's knowledge base for building and running mobile apps: company playbooks, the CPO's PRD, bet and experiment standards, analytics and Amplitude guides, growth playbooks, and each mobile project's documents. English only.",
  websiteUrl: 'https://knowledge.astraler.com',
};

const INSTRUCTIONS = `Astraler knowledge: how Astraler builds and runs mobile apps, and what each mobile project has decided.
Use it whenever a question touches Astraler's way of working (PRDs, bets, roadmapping, experiments, Amplitude, data taxonomy, metrics, retention, activation, onboarding, paywalls, lifecycle marketing, ASO, product strategy) or a named Astraler project.
How to use it:
- search_knowledge first. Narrow with scope: 'company' for playbooks and standards, a project slug such as 'spark' for that project. The knowledge base is English: translate the question into English before calling search_knowledge, keeping product names, screen names, event names, abbreviations and ids as written (MP, SoV, B1). Do not also search the untranslated wording; when results are thin, rephrase in English. Answer in the asker's language.
- A result is one section. To read it whole use get_section with its id; for a process or a summary of a whole document, use get_document with its document path.
- list_documents (or get_document "_map.md") shows what the knowledge base holds.
- Answer from what the documents say, and cite each fact as document title, section and version. If the knowledge base has nothing on it, say so rather than answering from general knowledge.`;

type RpcReq = { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: any };
const rpcOk = (id: RpcReq['id'], result: unknown) => ({ jsonrpc: '2.0', id: id ?? null, result });
const rpcErr = (id: RpcReq['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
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
      const allowed = (env.INSTANCES ?? '').split(',').map((x) => x.trim()).filter(Boolean);
      override = a._instance && allowed.includes(String(a._instance)) ? String(a._instance) : undefined;
      if (override) cache = undefined;
      try {
        if (name === 'search_knowledge') {
          if (!String(a.q ?? '').trim()) return rpcOk(m.id, textResult('q required', true));
          const { results, took_ms } = await searchKnowledge(env, a as SearchArgs);
          return rpcOk(m.id, textResult(formatResults(results, took_ms)));
        }
        if (name === 'get_section') {
          const t = await getSection(env, String(a.id ?? ''));
          return rpcOk(m.id, t ? textResult(t) : textResult('not found: use the `id` of a search_knowledge result', true));
        }
        if (name === 'get_document') {
          const t = await getDocument(env, String(a.file_path ?? ''));
          return rpcOk(m.id, t ? textResult(t) : textResult('not found: use a `document` from search_knowledge or a file_path from list_documents', true));
        }
        if (name === 'list_documents') return rpcOk(m.id, textResult(await listDocuments(env, a.scope)));
        return rpcErr(m.id, -32602, `unknown tool: ${name}`);
      } catch (e) {
        return rpcOk(m.id, textResult(e instanceof Error ? e.message : String(e), true));
      }
    }
    default: return rpcErr(m.id, -32601, `method not found: ${m.method}`);
  }
}

async function mcpRequest(env: Env, req: Request): Promise<Response> {
  if (req.method !== 'POST') return new Response(null, { status: 405 });
  let body: RpcReq | RpcReq[];
  try { body = await req.json(); } catch { return Response.json(rpcErr(null, -32700, 'parse error'), { status: 400 }); }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => mcpHandle(env, m)))).filter(Boolean);
    return out.length ? Response.json(out) : new Response(null, { status: 202 });
  }
  const out = await mcpHandle(env, body);
  return out ? Response.json(out) : new Response(null, { status: 202 });
}

// ---------- OAuth: /authorize signs in with the team key (until Cloudflare Access is on) ----------
const esc = (v: string) => v.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

function consentPage(d: Awaited<ReturnType<OAuthHelpers['describeConsent']>>, handle: string, error?: string): string {
  const origin = d.clientDomain ? `Công bố bởi <strong>${esc(d.clientDomain)}</strong>.` : 'Ứng dụng này tự đăng ký, tên chưa được xác minh.';
  return `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cấp quyền cho ${esc(d.clientName)}</title>
<style>body{font:16px/1.5 system-ui;max-width:28rem;margin:10vh auto;padding:0 1rem;color:#111}input,button{font:inherit;padding:.6rem .8rem;margin:.3rem 0}input{width:100%;box-sizing:border-box}button{cursor:pointer}.err{color:#b00020}</style>
<h1>Kho kiến thức Astraler</h1>
<p><strong>${esc(d.clientName)}</strong> muốn đọc kho kiến thức Astraler. ${origin} Token sẽ gửi tới <strong>${esc(d.redirectHost)}</strong>.</p>
${d.redirectIsLoopback ? '<p><strong>Quyền sẽ gửi tới một ứng dụng trên máy này.</strong> Chỉ tiếp tục nếu bạn vừa mở đăng nhập từ ứng dụng đó.</p>' : ''}
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post">
  <input type="hidden" name="handle" value="${esc(handle)}">
  <input type="password" name="passphrase" placeholder="Khoá của team" autocomplete="current-password" required autofocus>
  <button name="decision" value="approve">Cho phép</button>
  <button name="decision" value="deny" formnovalidate>Từ chối</button>
</form></html>`;
}

async function authorize(req: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const text = (msg: string, status = 400) => new Response(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  try {
    if (req.method === 'GET') {
      const r = await oauth.parseAuthRequest(req);
      const details = await oauth.describeConsent(r);
      const consent = await oauth.beginConsent(r);
      consent.headers.set('Content-Type', 'text/html; charset=utf-8');
      consent.headers.set('Content-Security-Policy', PAGE_CSP);
      return new Response(consentPage(details, consent.handle), { headers: consent.headers });
    }
    if (req.method !== 'POST') return text('method not allowed', 405);
    const form = await req.formData();
    const handle = String(form.get('handle') ?? '');
    if (form.get('decision') !== 'approve') {
      const denied = await oauth.denyConsent(req, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const pass = String(form.get('passphrase') ?? '');
    if (!env.API_KEY || !pass || !(await safeEqual(pass, env.API_KEY))) {
      const r = await oauth.parseAuthRequest(req).catch(() => null);
      if (!r) return text('Phiên hết hạn, hãy bắt đầu lại từ ứng dụng.');
      const details = await oauth.describeConsent(r);
      const h = new Headers({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': PAGE_CSP });
      return new Response(consentPage(details, handle, 'Sai khoá.'), { status: 401, headers: h });
    }
    const approved = await oauth.approveConsent(req, handle, { scope: ['mcp:read'] });
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request, userId: 'astraler', metadata: {}, scope: approved.request.scope, props: { userId: 'astraler' },
    });
    approved.headers.set('Location', redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  } catch (e) {
    if (e instanceof AuthorizationError && e.redirectTo) return Response.redirect(e.redirectTo, 302);
    if (e instanceof AuthorizationError) return text(e.description ?? 'authorization error');
    if (e instanceof CimdFetchError) return text('Không xác minh được ứng dụng này.');
    throw e;
  }
}

const makeProvider = (baseUrl: string) => new OAuthProvider<Env>({
  apiRoute: '/mcp',
  apiHandler: { fetch: (req: Request, env: Env) => mcpRequest(env, req) },
  defaultHandler: {
    fetch: (req: Request, env: Env) => {
      const p = new URL(req.url).pathname;
      if (p === '/authorize') return authorize(req, env);
      if (p === '/' || p === '/health') return Response.json({ ok: true, service: 'astra-knowledge', mcp: `${baseUrl}/mcp` });
      return new Response('not found', { status: 404 });
    },
  },
  authorizeEndpoint: '/authorize',
  tokenEndpoint: '/oauth/token',
  clientRegistrationEndpoint: '/oauth/register',
  clientIdMetadataDocumentEnabled: true,
  scopesSupported: ['mcp:read'],
  requiredScopes: ['mcp:read'],
  resourceMetadata: { resource: `${baseUrl}/mcp`, authorization_servers: [baseUrl] },
});
let provider: ReturnType<typeof makeProvider> | undefined;

// A Bearer team key works on /mcp directly (Claude Code, Codex, scripts); everything else goes through OAuth.
export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (new URL(req.url).pathname === '/mcp') {
      const h = req.headers.get('Authorization') ?? '';
      const tok = h.startsWith('Bearer ') ? h.slice(7) : '';
      if (env.API_KEY && tok && (await safeEqual(tok, env.API_KEY))) return mcpRequest(env, req);
    }
    provider ??= makeProvider(env.BASE_URL);
    return provider.fetch(req, env, ctx);
  },
};
