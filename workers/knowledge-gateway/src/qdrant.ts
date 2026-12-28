// Voyage + Qdrant behind the same small interface the tools already use for AI Search (mcp.ts: AiSearchNamespace),
// so tool names, arguments, output and sign-in stay as they are. The index is written by ../../sync.py.
//
// An "instance" here is a scope in one Qdrant collection: kb-mobile → company, kb-inside → inside, kb-spark-web → spark
// (SCOPES). Projects not loaded yet (LEGACY_PROJECTS, e.g. inception) still go to AI Search.
import type { Chunk } from './logic';

export interface QdrantEnv {
  QDRANT?: { fetch(input: string, init?: RequestInit): Promise<Response> }; // private binding (Workers VPC); else QDRANT_URL
  QDRANT_URL?: string;
  QDRANT_READ_KEY?: string;   // read-only key
  VOYAGE_API_KEY?: string;
  SCOPES?: string;            // "kb-mobile=company,kb-inside=inside,kb-spark-web=spark"
  LEGACY_PROJECTS?: string;   // "inception"
}
interface Item { id: string; key: string; status?: string; metadata?: Record<string, unknown> }
type ListArgs = { page?: number; per_page?: number; search?: string; status?: string };
type SearchReq = { messages: { role: string; content: string }[]; ai_search_options?: any };
interface Instance {
  search(o: SearchReq): Promise<{ chunks: Chunk[] }>;
  items: { list(o?: ListArgs): Promise<{ result: Item[]; result_info?: { total_count?: number } }>; get(id: string): { download(): Promise<{ body: ReadableStream }> } };
}
interface Namespace { get(name: string): Instance }
interface Point { id: string; score?: number; payload: { key: string; n?: number; section?: string; code?: string | null; text?: string; full?: string; meta?: Record<string, unknown> } }

const MODEL = 'voyage-4-large', DIM = 1024;   // must match sync.py
const PART_SCOPES = new Set(['company', 'inside', 'team-pm', 'team-pm-records']);   // loaded with sync.py --parts; any other scope is a documentation site
const CODE = /\b(?:REQ|NFR|AD)-\d+\b/g;
// Change logs repeat the words of every requirement they touched and crowd out the requirement itself, so they are
// searched only when the question is about a change.
const ABOUT_CHANGE = /\b(?:chang(?:e|ed|es|elog)|histor(?:y|ical)|what(?:'s| is) new|new in|release|removed?|dropped|previous(?:ly)?|before|since|when was|v\d+\.\d+)\b/i;
const DOWN = 'Search is unavailable right now: the knowledge index did not answer. This is not a sign-in problem, so reconnecting will not help; try again in a minute.';

async function json(r: Response, what: string): Promise<any> {
  if (r.ok) return r.json();
  console.warn(`${what} ${r.status}: ${(await r.text()).slice(0, 300)}`);
  throw new Error(DOWN);
}

/** One namespace per request: it keeps the question's embedding and each scope's list for that request only. */
export function qdrantNamespace(env: QdrantEnv, legacy?: Namespace): Namespace {
  const scopes = new Map((env.SCOPES ?? '').split(',').map((x) => x.split('=').map((y) => y.trim()) as [string, string]).filter(([a, b]) => a && b));
  const legacyPrefixes = (env.LEGACY_PROJECTS ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => `prj/${s}/`);
  const isLegacy = (path: string) => !!legacy && legacyPrefixes.some((p) => (path.endsWith('/') ? path : path + '/').startsWith(p));
  const embeds = new Map<string, Promise<number[]>>();
  const lists = new Map<string, Promise<Item[]>>();

  async function qdrant(path: string, body: unknown): Promise<any> {
    const init: RequestInit = { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json', 'api-key': env.QDRANT_READ_KEY ?? '' }, signal: AbortSignal.timeout(10_000) };
    let last: unknown;
    for (let n = 0; n < 2; n++) {   // one retry: a tunnel reconnect drops single requests
      try {
        const r = env.QDRANT ? await env.QDRANT.fetch('http://qdrant:6333' + path, init) : await fetch(env.QDRANT_URL + path, init);
        if (r.status < 500 || n) return (await json(r, 'qdrant ' + path)).result;
        last = r.status;
      } catch (e) { last = e; if (n) break; }
      init.signal = AbortSignal.timeout(10_000);
    }
    console.warn(`qdrant ${path}: ${last instanceof Error ? last.message : last}`);
    throw new Error(DOWN);
  }
  function embed(q: string): Promise<number[]> {
    let p = embeds.get(q);
    if (!p) {
      p = fetch('https://api.voyageai.com/v1/embeddings', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.VOYAGE_API_KEY}` }, signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ model: MODEL, input: [q], input_type: 'query', output_dimension: DIM }),
      }).then((r) => json(r, 'voyage'), (e) => { console.warn(`voyage: ${e}`); throw new Error(DOWN); }).then((d) => d.data[0].embedding as number[]);
      embeds.set(q, p);
    }
    return p;
  }
  function listScope(scope: string): Promise<Item[]> {
    let p = lists.get(scope);
    if (!p) {
      p = (async () => {
        const out: Item[] = [];
        for (let offset: unknown, n = 0; n < 10; n++) {
          const r = await qdrant('/collections/knowledge_docs/points/scroll', { filter: { must: [{ key: 'scope', match: { value: scope } }] }, limit: 1000, with_payload: ['key', 'meta'], ...(offset ? { offset } : {}) });
          out.push(...(r.points as Point[]).map((x) => ({ id: String(x.id), key: x.payload.key, status: 'completed', metadata: x.payload.meta ?? {} })));
          offset = r.next_page_offset;
          if (!offset) break;
        }
        return out.sort((a, b) => (a.key < b.key ? -1 : 1));
      })();
      lists.set(scope, p);
    }
    return p;
  }
  // Documents asked for in the same tick are read in one request (get_document reads up to 40 parts).
  let pending: { id: string; ok: (t: string) => void; no: (e: unknown) => void }[] = [];
  function readDoc(id: string): Promise<string> {
    return new Promise((ok, no) => {
      pending.push({ id, ok, no });
      if (pending.length > 1) return;
      queueMicrotask(async () => {
        const batch = pending; pending = [];
        try {
          const pts = await qdrant('/collections/knowledge_docs/points', { ids: [...new Set(batch.map((b) => b.id))], with_payload: ['text'] }) as Point[];
          const byId = new Map(pts.map((x) => [String(x.id), x.payload.text ?? '']));
          for (const b of batch) byId.has(b.id) ? b.ok(byId.get(b.id)!) : b.no(new Error('document not found in the index'));
        } catch (e) { batch.forEach((b) => b.no(e)); }
      });
    });
  }

  const toChunk = (p: Point, web: boolean, score: number): Chunk => {
    // A page of a documentation site shows the heading its passage sits under (formatResults reads the first line).
    const head = web && p.payload.section ? `## ${p.payload.section.split(' > ').pop()}\n\n` : '';
    return { id: String(p.id), score, text: head + (p.payload.text ?? ''), item: { key: p.payload.key, metadata: p.payload.meta ?? {} } };
  };

  function instance(name: string, scope: string): Instance {
    const old = () => legacy!.get(name);
    return {
      async search(o) {
        const q = o.messages.at(-1)?.content ?? '', r = o.ai_search_options?.retrieval ?? {}, f = r.filters ?? {};
        const folder = String(f.folder?.$gte ?? ''), page = String(o.ai_search_options?.page ?? '');
        if (folder && isLegacy(folder)) return old().search(o);
        if (folder.startsWith('prj/')) return { chunks: [] };   // a project's pages are in its own scope
        const web = !folder && !PART_SCOPES.has(scope);
        const must: unknown[] = [{ key: 'scope', match: { value: scope } }];
        if (folder) must.push({ key: 'folders', match: { value: folder } });
        if (page) must.push({ key: 'key', match: { value: page } });
        if (f.is_latest) must.push({ key: 'meta.is_latest', match: { value: true } });
        const must_not = web && !page && !ABOUT_CHANGE.test(q) ? [{ key: 'history', match: { value: true } }] : [];
        const limit = Math.min(50, Number(r.max_num_results) || 24), with_payload = ['key', 'n', 'section', 'code', 'text', 'meta'];
        const codes = [...new Set(q.toUpperCase().match(CODE) ?? [])];
        const [byCode, near] = await Promise.all([
          codes.length ? qdrant('/collections/knowledge/points/scroll', { filter: { must: [...must, { key: 'code', match: { any: codes } }], must_not }, limit: 12, with_payload }) : { points: [] },
          embed(q).then((query) => qdrant('/collections/knowledge/points/query', { query, using: 'dense', limit, with_payload, filter: { must, must_not } })),
        ]);
        const exact = byCode.points as Point[], seen = new Set(exact.map((p) => p.id));
        return { chunks: [...exact.map((p) => toChunk(p, web, 1)), ...(near.points as Point[]).filter((p) => !seen.has(p.id)).map((p) => toChunk(p, web, p.score ?? 0))] };
      },
      items: {
        async list(o = {}) {
          const search = o.search ?? '', per = o.per_page ?? 50, page = o.page ?? 1;
          if (search && isLegacy(search)) return old().items.list(o);
          if (o.status && o.status !== 'completed') return { result: [], result_info: { total_count: 0 } };   // sync.py fails loudly instead of leaving an old copy
          const all = (await listScope(scope)).filter((it) => it.key.includes(search));
          return { result: all.slice((page - 1) * per, page * per), result_info: { total_count: all.length } };
        },
        get: (id) => ({
          async download() {
            const text = await readDoc(id).catch((e) => { if (legacy && /not found/.test(String(e))) return null; throw e; });
            return text === null ? old().items.get(id).download() : { body: new Response(text).body! };
          },
        }),
      },
    };
  }
  return { get: (name) => { const s = scopes.get(name); if (s) return instance(name, s); if (legacy) return legacy.get(name); throw new Error(`unknown instance ${name}`); } };
}
