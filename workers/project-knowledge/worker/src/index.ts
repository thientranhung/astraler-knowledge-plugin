// KB Prj Worker: the second brain of ONE project (one deployment = one project = its own D1, Vectorize, R2, KV).
// Hybrid search (D1 FTS5 BM25 + Vectorize bge-m3, RRF) over document sections, served as MCP to readers;
// the project's PM pushes documents and answers questions over plain REST. Contract: docs/proposals/kb-api-v3.md.
// The company KB (KB PM, astra-mobile-knowledge) is a separate deployment; nothing here talks to it.
import { Hono } from 'hono';
import { OAuthProvider, AuthorizationError, CimdFetchError, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { parseDoc, stripFrontmatter } from './sections';

export interface Env {
  DB: D1Database;
  RAW: R2Bucket;
  VECTORS: VectorizeIndex;
  AI: Ai;
  /** Admin key of this instance: /admin/* only (and a reader sign-in for the admin). */
  API_KEY?: string;
  /** Public origin of this instance, e.g. https://lumo.knowledge.astraler.com. */
  BASE_URL: string;
  /** Must be "project": only then are the project tools (ask_pm, recent_changes) and the push routes served. */
  KB_KIND?: string;
  /** One or two sentences: what this KB holds. Goes into the tool descriptions so a model with several KBs picks the right one. */
  KB_DESCRIPTION?: string;
  /** Short display name, e.g. "Lumo". */
  KB_NAME?: string;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
}

const MODEL = '@cf/baai/bge-m3';
const EMBED_BATCH = 25;
export const KINDS = ['card', 'ledger', 'source', 'warning', 'changelog'] as const;
export const MATURITIES = ['draft', 'review', 'final', 'superseded', 'unknown'] as const;
const app = new Hono<{ Bindings: Env; Variables: { label?: string } }>();

// ---------- helpers ----------
const enc = new TextEncoder();
async function sha256hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  const subtle = crypto.subtle as any;
  if (typeof subtle.timingSafeEqual === 'function') return subtle.timingSafeEqual(ha, hb);   // workerd
  const x = new Uint8Array(ha), y = new Uint8Array(hb);                                       // fixed-length digests: plain constant-time fold
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}
const toF32Blob = (v: number[]) => new Float32Array(v).buffer as ArrayBuffer;
function chunk<T>(a: T[], n: number): T[][] {
  const o: T[][] = [];
  for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n));
  return o;
}
async function embed(env: Env, texts: string[]): Promise<number[][]> {
  const out: number[][] = [];
  for (const part of chunk(texts, EMBED_BATCH)) {
    const r = (await env.AI.run(MODEL as any, { text: part })) as unknown as { data: number[][] };
    out.push(...r.data);
  }
  return out;
}
const embedText = (s: { doc_title: string; heading_path: string; body: string }) => `${s.doc_title}\n${s.heading_path}\n${s.body}`.slice(0, 2000);
const hex = (n: number) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');
const isProject = (env: Env) => env.KB_KIND === 'project';
const bearer = (req: Request) => { const h = req.headers.get('Authorization') ?? ''; return h.startsWith('Bearer ') ? h.slice(7) : ''; };

/** Path inside the project (stored as is). Null when it is not an acceptable relative *.md path. */
export function cleanPath(path: unknown): string | null {
  if (typeof path !== 'string' || !path || path.length > 300) return null;
  if (path.startsWith('/') || path.includes('\\') || path.includes('\0') || !path.endsWith('.md')) return null;
  if (path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return null;
  return path;
}

// ---------- tokens ----------
type Role = 'read' | 'write';
interface Who { label: string; tokenHash: string | null }
/** A live (not revoked) token of this role, looked up by the SHA-256 of what the caller sent. */
async function lookupToken(env: Env, tok: string, role: Role): Promise<Who | null> {
  if (!tok) return null;
  const tokenHash = await sha256hex(tok);
  const row = await env.DB.prepare('SELECT label FROM tokens WHERE token_hash=? AND role=? AND revoked_at IS NULL').bind(tokenHash, role).first<{ label: string }>();
  return row ? { label: row.label, tokenHash } : null;
}
async function tokenStillValid(env: Env, who: Who): Promise<boolean> {
  if (!who.tokenHash) return true;                       // the admin key session: its key is re-checked by the caller of /authorize only
  return !!(await env.DB.prepare("SELECT 1 AS x FROM tokens WHERE token_hash=? AND role='read' AND revoked_at IS NULL").bind(who.tokenHash).first());
}
/** What a reader may paste: a read key, or the instance's admin key. */
async function readerFromKey(env: Env, key: string): Promise<Who | null> {
  if (env.API_KEY && key && (await safeEqual(key, env.API_KEY))) return { label: 'admin', tokenHash: null };
  return lookupToken(env, key, 'read');
}

// ---------- auth for the REST routes ----------
// Three doors, none opens another: /admin/* = API_KEY; push routes = a write token; /mcp = a read key (or the OAuth sign-in).
app.get('/health', (c) => c.text('ok'));
const PUSH_ROUTES = new Set(['/docs', '/ingest-doc', '/delete-doc', '/questions']);
app.use('*', async (c, next) => {
  const path = new URL(c.req.url).pathname;
  const tok = bearer(c.req.raw);
  if (path.startsWith('/admin/')) {
    const key = c.env.API_KEY;
    if (!key || !tok || !(await safeEqual(tok, key))) return c.json({ error: 'unauthorized' }, 401);
    return next();
  }
  if (PUSH_ROUTES.has(path) || path.startsWith('/questions/')) {
    if (!isProject(c.env)) return c.json({ error: 'not found' }, 404);
    const who = await lookupToken(c.env, tok, 'write');
    if (!who) return c.json({ error: 'unauthorized' }, 401);
    c.set('label', who.label);
    return next();
  }
  return next();
});

// ---------- ingest ----------
interface IngestInput { file_path: string; content: string; file_hash: string; kind: string; maturity: string; read: number | null; force?: boolean }
type Out = { code: number; json: Record<string, unknown> };
type ChangeRow = { heading_path: string; change: 'added' | 'changed' | 'removed' };

async function ingestDoc(env: Env, b: IngestInput): Promise<Out> {
  const fileHash = b.file_hash;
  const log = (status: string, n: number, embedded: number, deleted: number, error: string | null) =>
    env.DB.prepare('INSERT INTO ingest_log(file_path,file_hash,action,status,sections,embedded,deleted,error) VALUES (?,?,?,?,?,?,?,?)')
      .bind(b.file_path, fileHash, 'ingest', status, n, embedded, deleted, error).run();
  const logChanges = (rows: ChangeRow[]) => b.kind === 'changelog' ? [] : rows.map((r) =>
    env.DB.prepare('INSERT INTO changes(file_path,heading_path,change,kind,maturity) VALUES (?,?,?,?,?)').bind(b.file_path, r.heading_path, r.change, b.kind, b.maturity));

  const prior = await env.DB.prepare('SELECT file_hash, kind, maturity, read FROM docs WHERE file_path=?').bind(b.file_path)
    .first<{ file_hash: string; kind: string; maturity: string; read: number | null }>();
  const sameMeta = !prior || (prior.kind === b.kind && prior.maturity === b.maturity && prior.read === b.read);
  if (prior?.file_hash === fileHash && !b.force) {
    // content unchanged: only a metadata change (e.g. draft -> final) is applied, and logged as one change of the document
    if (!sameMeta) {
      await env.DB.batch([
        env.DB.prepare("UPDATE docs SET kind=?, maturity=?, read=?, updated_at=datetime('now') WHERE file_path=?").bind(b.kind, b.maturity, b.read, b.file_path),
        ...logChanges([{ heading_path: '', change: 'changed' }]),
      ]);
    }
    return { code: 200, json: { status: 'skipped', sections: 0, embedded: 0, deleted: 0, ...(sameMeta ? {} : { metadata_updated: true }) } };
  }

  try {
    await env.RAW.put(`raw/docs/${b.file_path}`, b.content, { customMetadata: { file_hash: fileHash } });
    const fallback = b.file_path.split('/').pop()!.replace(/\.md$/, '');
    // project documents carry YAML frontmatter; it would otherwise become a section and hide the H1 title
    const doc = parseDoc(stripFrontmatter(b.content), fallback);
    if (!doc.sections.length) doc.sections.push({ heading_path: '', ord: 0, part: 0, body: doc.title });   // a title-only note is still findable
    const rows = await Promise.all(doc.sections.map(async (s) => {
      const r = { ...s, doc_title: doc.title };
      return { ...r, id: (await sha256hex(`${b.file_path}|${s.heading_path}|${s.ord}|${s.part}`)).slice(0, 32), content_hash: await sha256hex(`${doc.title}|${s.heading_path}|${s.body}`) };
    }));

    const existing = await env.DB.prepare('SELECT id, heading_path, part, content_hash, (embedding IS NOT NULL) AS has_emb FROM sections WHERE file_path=? ORDER BY ord, part')
      .bind(b.file_path).all<{ id: string; heading_path: string; part: number; content_hash: string; has_emb: number }>();
    const ex = new Map(existing.results.map((r) => [r.id, r]));
    const toEmbed = rows.filter((r) => { const e = ex.get(r.id); return !e || e.content_hash !== r.content_hash || !e.has_emb; });
    const vecs = toEmbed.length ? await embed(env, toEmbed.map(embedText)) : [];
    const vecById = new Map(toEmbed.map((r, i) => [r.id, vecs[i]]));

    // What changed, per heading. Section ids include `ord`, so inserting a heading in the middle gives every later section a new id:
    // changes are therefore matched by (heading, part, occurrence), never by id. A heading split into parts counts once; changed beats added beats removed.
    const keyed = <T extends { heading_path: string; part: number }>(list: T[]) => {
      const seen = new Map<string, number>();
      return list.map((r) => { const base = `${r.heading_path}\u0000${r.part}`; const n = seen.get(base) ?? 0; seen.set(base, n + 1); return { r, key: `${base}\u0000${n}` }; });
    };
    const oldByKey = new Map(keyed(existing.results).map(({ r, key }) => [key, r]));
    const newKeyed = keyed(rows);
    const newKeys = new Set(newKeyed.map((x) => x.key));
    const rank = { removed: 0, added: 1, changed: 2 } as const;
    const ch = new Map<string, ChangeRow['change']>();
    const mark = (h: string, c: ChangeRow['change']) => { const cur = ch.get(h); if (!cur || rank[c] > rank[cur]) ch.set(h, c); };
    for (const { r, key } of newKeyed) { const o = oldByKey.get(key); if (!o) mark(r.heading_path, 'added'); else if (o.content_hash !== r.content_hash) mark(r.heading_path, 'changed'); }
    for (const [key, o] of oldByKey) if (!newKeys.has(key)) mark(o.heading_path, 'removed');
    const keep = new Set(rows.map((r) => r.id));
    const stale = existing.results.filter((r) => !keep.has(r.id));
    // a heading that still exists was not removed, only reshaped
    const liveHeadings = new Set(rows.map((r) => r.heading_path));
    for (const [h, c] of [...ch]) if (c === 'removed' && liveHeadings.has(h)) ch.delete(h);
    if (!sameMeta && ch.size === 0) ch.set('', 'changed');   // only the metadata moved (e.g. draft -> final)

    const p = doc.provenance;
    const stmts: D1PreparedStatement[] = [env.DB.prepare(`INSERT INTO docs (file_path,title,file_hash,kind,maturity,read,author,fetched_at,provenance_note,section_count)
      VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(file_path) DO UPDATE SET title=excluded.title, file_hash=excluded.file_hash, kind=excluded.kind, maturity=excluded.maturity, read=excluded.read,
        author=excluded.author, fetched_at=excluded.fetched_at, provenance_note=excluded.provenance_note, section_count=excluded.section_count, updated_at=datetime('now')`)
      .bind(b.file_path, doc.title, fileHash, b.kind, b.maturity, b.read, p.author, p.fetched_at, p.note, rows.length)];
    const up = env.DB.prepare(`INSERT INTO sections (id,file_path,doc_title,heading_path,ord,part,body,content_hash,embedding,embedding_model)
      VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET doc_title=excluded.doc_title, heading_path=excluded.heading_path, ord=excluded.ord, part=excluded.part, body=excluded.body,
        content_hash=excluded.content_hash, embedding=COALESCE(excluded.embedding, sections.embedding), updated_at=datetime('now')`);
    for (const r of rows) stmts.push(up.bind(r.id, b.file_path, r.doc_title, r.heading_path, r.ord, r.part, r.body, r.content_hash,
      vecById.has(r.id) ? toF32Blob(vecById.get(r.id)!) : null, MODEL));
    for (const s of stale) stmts.push(env.DB.prepare('DELETE FROM sections WHERE id=?').bind(s.id));
    stmts.push(...logChanges([...ch].map(([heading_path, change]) => ({ heading_path, change }))));
    for (const part of chunk(stmts, 50)) await env.DB.batch(part);

    for (const part of chunk(toEmbed, 100)) await env.VECTORS.upsert(part.map((r) => ({ id: r.id, values: vecById.get(r.id)! })));
    if (stale.length) for (const part of chunk(stale.map((s) => s.id), 100)) await env.VECTORS.deleteByIds(part);

    await log('ok', rows.length, toEmbed.length, stale.length, null);
    return { code: 200, json: { status: 'ok', title: doc.title, sections: rows.length, embedded: toEmbed.length, deleted: stale.length } };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await log('failed', 0, 0, 0, msg.slice(0, 500));
    return { code: 500, json: { status: 'failed', error: msg } };
  }
}

async function deleteDoc(env: Env, file_path: string): Promise<Out> {
  const doc = await env.DB.prepare('SELECT kind, maturity FROM docs WHERE file_path=?').bind(file_path).first<{ kind: string; maturity: string }>();
  if (!doc) return { code: 200, json: { status: 'ok', deleted: 0 } };
  const secs = (await env.DB.prepare('SELECT id, heading_path FROM sections WHERE file_path=?').bind(file_path).all<{ id: string; heading_path: string }>()).results;
  const headings = [...new Set(secs.map((s) => s.heading_path))];
  await env.DB.batch([
    ...(doc.kind === 'changelog' ? [] : headings.map((h) => env.DB.prepare("INSERT INTO changes(file_path,heading_path,change,kind,maturity) VALUES (?,?,'removed',?,?)").bind(file_path, h, doc.kind, doc.maturity))),
    env.DB.prepare('DELETE FROM sections WHERE file_path=?').bind(file_path),
    env.DB.prepare('DELETE FROM docs WHERE file_path=?').bind(file_path),
    env.DB.prepare('INSERT INTO ingest_log(file_path,action,status,deleted) VALUES (?,?,?,?)').bind(file_path, 'delete', 'ok', secs.length),
  ]);
  for (const part of chunk(secs.map((s) => s.id), 100)) await env.VECTORS.deleteByIds(part);
  await env.RAW.delete(`raw/docs/${file_path}`);
  return { code: 200, json: { status: 'ok', deleted: secs.length } };
}

// ---------- push routes (write token) ----------
app.get('/docs', async (c) => {
  const r = await c.env.DB.prepare('SELECT file_path, file_hash, kind, maturity, read FROM docs ORDER BY file_path').all<{ file_path: string; file_hash: string; kind: string; maturity: string; read: number | null }>();
  return c.json(r.results.map((d) => ({ path: d.file_path, file_hash: d.file_hash, kind: d.kind, maturity: d.maturity, ...(d.kind === 'source' ? { read: d.read } : {}) })));
});

app.post('/ingest-doc', async (c) => {
  const b = await c.req.json<{ path?: string; content?: string; kind?: string; maturity?: string; read?: boolean | number; file_hash?: string }>().catch(() => null);
  const file_path = b ? cleanPath(b.path) : null;
  if (!b || !file_path || typeof b.content !== 'string') return c.json({ error: 'bad request: need path (relative *.md inside the project) and content' }, 400);
  if (!KINDS.includes(b.kind as never)) return c.json({ error: `bad request: kind must be one of ${KINDS.join(', ')}` }, 400);
  const maturity = b.maturity ?? 'unknown';
  if (!MATURITIES.includes(maturity as never)) return c.json({ error: `bad request: maturity must be one of ${MATURITIES.join(', ')}` }, 400);
  if (typeof b.file_hash !== 'string' || !b.file_hash || b.file_hash.length > 64) return c.json({ error: 'bad request: file_hash required (knowledge.py hash)' }, 400);
  const r = await ingestDoc(c.env, { file_path, content: b.content, file_hash: b.file_hash, kind: b.kind!, maturity, read: b.kind === 'source' ? (b.read ? 1 : 0) : null });
  return c.json(r.json, r.code as 200);
});

app.post('/delete-doc', async (c) => {
  const b = await c.req.json<{ path?: string }>().catch(() => null);
  const file_path = b ? cleanPath(b.path) : null;
  if (!file_path) return c.json({ error: 'bad request: need path' }, 400);
  const r = await deleteDoc(c.env, file_path);
  return c.json(r.json, r.code as 200);
});

app.get('/questions', async (c) => {
  const status = c.req.query('status');
  if (status && !['open', 'answered', 'dropped'].includes(status)) return c.json({ error: 'bad request: status' }, 400);
  const r = await c.env.DB.prepare(`SELECT id, asked_by, channel, question, context, status, answer_ref, created_at FROM questions${status ? ' WHERE status=?' : ''} ORDER BY id`)
    .bind(...(status ? [status] : [])).all();
  return c.json(r.results);
});

app.post('/questions/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const b = await c.req.json<{ status?: string; answer_ref?: string }>().catch(() => null);
  if (!Number.isInteger(id) || !b || !['answered', 'dropped'].includes(b.status ?? '')) return c.json({ error: 'bad request: status must be answered or dropped' }, 400);
  if (b.status === 'answered' && !b.answer_ref) return c.json({ error: 'bad request: answered needs answer_ref' }, 400);
  const r = await c.env.DB.prepare('UPDATE questions SET status=?, answer_ref=? WHERE id=?').bind(b.status, b.answer_ref ?? null, id).run();
  return r.meta.changes ? c.json({ status: 'ok', id }) : c.json({ error: 'not found' }, 404);
});

// ---------- admin (API_KEY) ----------
app.get('/admin/tokens', async (c) => c.json((await c.env.DB.prepare('SELECT label,role,created_at,revoked_at FROM tokens ORDER BY created_at, label').all()).results));
app.post('/admin/tokens', async (c) => {
  const b = await c.req.json<{ label?: string; role?: string }>().catch(() => null);
  if (!b?.label?.trim() || !['read', 'write'].includes(b.role ?? '')) return c.json({ error: 'bad request: label, role read|write' }, 400);
  const token = `${b.role === 'read' ? 'kbr' : 'kbw'}_${hex(32)}`;
  await c.env.DB.prepare('INSERT INTO tokens(token_hash,label,role) VALUES (?,?,?)').bind(await sha256hex(token), b.label.trim(), b.role).run();
  return c.json({ status: 'ok', label: b.label.trim(), role: b.role, token });   // the only time the token exists in clear
});
app.post('/admin/tokens/revoke', async (c) => {
  const b = await c.req.json<{ label?: string; role?: string }>().catch(() => null);
  if (!b?.label) return c.json({ error: 'bad request: label' }, 400);
  const r = await c.env.DB.prepare("UPDATE tokens SET revoked_at=datetime('now') WHERE label=? AND revoked_at IS NULL AND (? IS NULL OR role=?)").bind(b.label, b.role ?? null, b.role ?? null).run();
  return c.json({ status: 'ok', revoked: r.meta.changes });
});
app.get('/admin/stats', async (c) => {
  const db = c.env.DB;
  const [docs, secs, open, fails, vec] = await Promise.all([
    db.prepare('SELECT COUNT(*) n FROM docs').first<{ n: number }>(),
    db.prepare('SELECT COUNT(*) n FROM sections').first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) n FROM questions WHERE status='open'").first<{ n: number }>(),
    db.prepare("SELECT file_path,action,error,created_at FROM ingest_log WHERE status='failed' ORDER BY id DESC LIMIT 10").all(),
    c.env.VECTORS.describe().catch(() => null),
  ]);
  return c.json({ kb: c.env.KB_NAME ?? null, kind: c.env.KB_KIND ?? null, docs: docs?.n ?? 0, sections: secs?.n ?? 0, open_questions: open?.n ?? 0, recent_failures: fails.results, vectorize: vec });
});

// ---------- search ----------
interface SearchParams { q: string; file_path?: string; k?: number; mode?: 'hybrid' | 'semantic' | 'keyword' }
type Row = { id: string; file_path: string; doc_title: string; heading_path: string; part: number; body: string; kind: string; maturity: string; read: number | null };
const COLS = 'sections.id, sections.file_path, sections.doc_title, sections.heading_path, sections.part, sections.body, docs.kind, docs.maturity, docs.read';

function ftsQuery(q: string): string {
  const toks = q.normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1).slice(0, 12);
  return toks.map((t) => `"${t}"`).join(' OR ');
}

async function search(env: Env, p: SearchParams) {
  const k = Math.min(Math.max(Number(p.k) || 8, 1), 30);
  const mode = p.mode ?? 'hybrid';
  const fileWhere = p.file_path ? ' AND sections.file_path=?' : '';
  const fileBind = p.file_path ? [p.file_path] : [];
  const keywordP = async (): Promise<Row[]> => {
    const fq = ftsQuery(p.q);
    if (!fq) return [];
    const sql = `SELECT ${COLS} FROM sections_fts JOIN sections ON sections.rowid=sections_fts.rowid JOIN docs ON docs.file_path=sections.file_path
      WHERE sections_fts MATCH ?${fileWhere} ORDER BY bm25(sections_fts, 2.0, 3.0, 1.0) LIMIT ?`;
    return (await env.DB.prepare(sql).bind(fq, ...fileBind, k * 3).all<Row>()).results;
  };
  const semanticP = async (): Promise<Row[]> => {
    const [v] = await embed(env, [p.q.slice(0, 1000)]);
    const res = await env.VECTORS.query(v, { topK: Math.min(k * 3, 100), returnMetadata: 'none' });
    const ids = res.matches.map((m) => m.id);
    if (!ids.length) return [];
    const rows = (await env.DB.prepare(`SELECT ${COLS} FROM sections JOIN docs ON docs.file_path=sections.file_path WHERE sections.id IN (${ids.map(() => '?').join(',')})${fileWhere}`)
      .bind(...ids, ...fileBind).all<Row>()).results;
    const m = new Map(rows.map((r) => [r.id, r]));
    return ids.map((id) => m.get(id)).filter((r): r is Row => !!r).slice(0, k * 3);
  };
  const [sem, kw] = await Promise.all([
    mode === 'keyword' ? Promise.resolve([] as Row[]) : semanticP(),
    mode === 'semantic' ? Promise.resolve([] as Row[]) : keywordP(),
  ]);
  const score = new Map<string, { row: Row; s: number }>();
  for (const list of [sem, kw]) list.forEach((row, rank) => {
    const e = score.get(row.id) ?? { row, s: 0 };
    e.s += 1 / (60 + rank + 1);
    score.set(row.id, e);
  });
  return [...score.values()].sort((a, b) => b.s - a.s).slice(0, k).map(({ row, s }) => ({ row, score: Number(s.toFixed(5)) }));
}

const sourceOf = (r: Pick<Row, 'file_path' | 'heading_path' | 'id'>) => ({ path: r.file_path, heading_path: r.heading_path, section_id: r.id });

/** Open warnings (kind = warning, not superseded) that match the query by keyword. The PM sends only open issues, so a warning document is an open one. */
async function warningsFor(env: Env, q: string) {
  const fq = ftsQuery(q);
  if (!fq) return [];
  const rows = (await env.DB.prepare(`SELECT ${COLS} FROM sections_fts JOIN sections ON sections.rowid=sections_fts.rowid JOIN docs ON docs.file_path=sections.file_path
    WHERE sections_fts MATCH ? AND docs.kind='warning' AND docs.maturity<>'superseded' ORDER BY bm25(sections_fts, 2.0, 3.0, 1.0) LIMIT 3`).bind(fq).all<Row>()).results;
  return rows.map((r) => ({ maturity: r.maturity, source: sourceOf(r), snippet: r.body.slice(0, 300) }));
}

async function getSection(env: Env, id: string) {
  const s = await env.DB.prepare('SELECT id,file_path,doc_title,heading_path,ord FROM sections WHERE id=?').bind(id).first<{ id: string; file_path: string; doc_title: string; heading_path: string; ord: number }>();
  if (!s) return null;
  const parts = (await env.DB.prepare('SELECT body FROM sections WHERE file_path=? AND ord=? ORDER BY part').bind(s.file_path, s.ord).all<{ body: string }>()).results;   // the whole section: every part
  const doc = await env.DB.prepare('SELECT title,kind,maturity,read,author,fetched_at,provenance_note FROM docs WHERE file_path=?').bind(s.file_path).first();
  return { id: s.id, path: s.file_path, doc_title: s.doc_title, heading_path: s.heading_path, body: parts.map((p) => p.body).join('\n\n'), document: doc };
}
async function getDocument(env: Env, path: string) {
  const doc = await env.DB.prepare('SELECT * FROM docs WHERE file_path=?').bind(path).first();
  if (!doc) return null;
  const secs = (await env.DB.prepare('SELECT heading_path, part, body FROM sections WHERE file_path=? ORDER BY ord, part').bind(path).all<{ heading_path: string; part: number; body: string }>()).results;
  return { doc, text: secs.map((s) => (s.part === 0 && s.heading_path ? `## ${s.heading_path}\n\n` : '') + s.body).join('\n\n') };
}

// ---------- recent_changes ----------
const DAY = 86400_000;
/** 'YYYY-MM-DD' or a full ISO timestamp -> the 'YYYY-MM-DD HH:MM:SS' (UTC) form D1's datetime('now') writes. Null when unparseable. */
function sinceStamp(s: unknown): string | null {
  if (s === undefined || s === null || s === '') return new Date(Date.now() - 14 * DAY).toISOString().slice(0, 19).replace('T', ' ');
  const t = Date.parse(String(s));
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 19).replace('T', ' ');
}
async function recentChanges(env: Env, since: string, limit: number) {
  const changes = (await env.DB.prepare("SELECT at, file_path AS path, heading_path, kind, maturity, change FROM changes WHERE at >= ? AND kind<>'changelog' ORDER BY id DESC LIMIT ?").bind(since, limit).all()).results;
  // the PM's own words: sections of the changelog document whose heading is "<kb_version> · <date>"
  const sections = (await env.DB.prepare("SELECT sections.file_path, sections.heading_path, sections.ord, sections.part, sections.body FROM sections JOIN docs ON docs.file_path=sections.file_path WHERE docs.kind='changelog' ORDER BY sections.file_path, sections.ord, sections.part").all<{ file_path: string; heading_path: string; ord: number; part: number; body: string }>()).results;
  const byEntry = new Map<string, { path: string; heading_path: string; body: string }>();
  for (const s of sections) {
    const key = `${s.file_path}#${s.ord}`;
    const e = byEntry.get(key);
    if (e) e.body += `\n\n${s.body}`; else byEntry.set(key, { path: s.file_path, heading_path: s.heading_path, body: s.body });
  }
  const sinceDay = since.slice(0, 10);
  const changelog = [...byEntry.values()].flatMap((e) => {
    const m = /^(.*?)\s*·\s*(\d{4}-\d{2}-\d{2})\s*$/.exec(e.heading_path);
    return m && m[2] >= sinceDay ? [{ version: m[1], date: m[2], path: e.path, heading_path: e.heading_path, body: e.body }] : [];
  }).sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { since, changes, changelog };
}

// ---------- MCP (Streamable HTTP, stateless) ----------
const desc = (env: Env) => env.KB_DESCRIPTION?.trim() || 'Knowledge base of one project.';
function mcpTools(env: Env) {
  const tools: object[] = [
    {
      name: 'search_knowledge',
      description: `${desc(env)} Hybrid semantic + keyword search, Vietnamese or English. Each result says its kind (card, ledger, source, warning, changelog) and maturity (draft, review, final, superseded, unknown). Open warnings that match the question come back in "warnings". Read one section in full with get_section.`,
      inputSchema: { type: 'object', properties: {
        q: { type: 'string', description: 'Question or keywords, Vietnamese or English' },
        file_path: { type: 'string', description: 'Only search inside this document (path from list_documents)' },
        k: { type: 'number', description: 'Number of results, 1-30, default 8' },
        mode: { type: 'string', enum: ['hybrid', 'semantic', 'keyword'] },
      }, required: ['q'] },
    },
    { name: 'get_section', description: `Full text of one section by id (from search_knowledge). ${desc(env)}`,
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
    { name: 'get_document', description: `Full text of one document by path (from list_documents). ${desc(env)}`,
      inputSchema: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } },
    { name: 'list_documents', description: `List every document in this knowledge base: path, title, kind, maturity. ${desc(env)}`,
      inputSchema: { type: 'object', properties: {} } },
  ];
  if (isProject(env)) tools.push(
    { name: 'ask_pm', description: "Leave a question for this project's PM when the knowledge base has no answer. Returns the question id; the PM answers it later.",
      inputSchema: { type: 'object', properties: { question: { type: 'string' }, context: { type: 'string', description: 'What you were doing and what you already found' } }, required: ['question'] } },
    { name: 'recent_changes', description: 'What changed in this project knowledge recently: documents and sections added, changed or removed since a date (newest first), plus the PM\'s changelog entries for that period. Use for "what is new / what changed lately".',
      inputSchema: { type: 'object', properties: { since: { type: 'string', description: 'ISO date (YYYY-MM-DD) or timestamp; default 14 days ago' }, limit: { type: 'number', description: '1-200, default 50' } } } },
  );
  return tools;
}

type RpcReq = { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: any };
const rpcOk = (id: RpcReq['id'], result: unknown) => ({ jsonrpc: '2.0', id: id ?? null, result });
const rpcErr = (id: RpcReq['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const textResult = (text: string, isError = false) => ({ content: [{ type: 'text', text }], isError });
const jsonResult = (v: unknown) => textResult(JSON.stringify(v, null, 2));

async function mcpHandle(env: Env, m: RpcReq, who: Who): Promise<object | null> {
  if (m.id === undefined) return null;
  switch (m.method) {
    case 'initialize':
      return rpcOk(m.id, { protocolVersion: m.params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: `astraler-${(env.KB_NAME ?? 'prj').toLowerCase()}-kb`, version: '3.0.0' } });
    case 'ping': return rpcOk(m.id, {});
    case 'tools/list': return rpcOk(m.id, { tools: mcpTools(env) });
    case 'tools/call': {
      const { name, arguments: a = {} } = m.params ?? {};
      try {
        if (name === 'search_knowledge') {
          const q = String(a.q ?? '').trim();
          if (!q) return rpcOk(m.id, textResult('q required', true));
          const t0 = Date.now();
          const hits = await search(env, { q, file_path: a.file_path, k: a.k, mode: a.mode });
          const results = hits.map(({ row, score }) => ({
            kind: row.kind, maturity: row.maturity, ...(row.kind === 'source' ? { read: !!row.read } : {}),
            source: sourceOf(row), doc_title: row.doc_title, snippet: row.body.slice(0, 300), score,
          }));
          return rpcOk(m.id, jsonResult({ results, warnings: await warningsFor(env, q), took_ms: Date.now() - t0 }));
        }
        if (name === 'get_section') {
          const r = await getSection(env, String(a.id ?? ''));
          return rpcOk(m.id, r ? jsonResult(r) : textResult('not found', true));
        }
        if (name === 'get_document') {
          const r = await getDocument(env, String(a.file_path ?? ''));
          return rpcOk(m.id, r ? textResult(`${JSON.stringify(r.doc, null, 2)}\n\n${r.text}`) : textResult('not found', true));
        }
        if (name === 'list_documents') {
          const r = await env.DB.prepare('SELECT file_path AS path, title, kind, maturity, read, author, fetched_at, section_count FROM docs ORDER BY file_path').all();
          return rpcOk(m.id, textResult(JSON.stringify(r.results, null, 2)));
        }
        if (name === 'ask_pm' && isProject(env)) {
          const question = String(a.question ?? '').trim();
          if (!question) return rpcOk(m.id, textResult('question required', true));
          const ins = await env.DB.prepare("INSERT INTO questions(asked_by,channel,question,context,status) VALUES (?,?,?,?,'open')")
            .bind(who.label, 'mcp', question.slice(0, 2000), a.context ? String(a.context).slice(0, 4000) : null).run();
          return rpcOk(m.id, jsonResult({ id: ins.meta.last_row_id, status: 'open' }));
        }
        if (name === 'recent_changes' && isProject(env)) {
          const since = sinceStamp(a.since);
          if (!since) return rpcOk(m.id, textResult('since must be an ISO date, e.g. 2026-11-01', true));
          return rpcOk(m.id, jsonResult(await recentChanges(env, since, Math.min(Math.max(Number(a.limit) || 50, 1), 200))));
        }
        return rpcErr(m.id, -32602, `unknown tool: ${name}`);
      } catch (e) {
        return rpcOk(m.id, textResult(e instanceof Error ? e.message : String(e), true));
      }
    }
    default: return rpcErr(m.id, -32601, `method not found: ${m.method}`);
  }
}

async function mcpRequest(env: Env, req: Request, who: Who): Promise<Response> {
  if (req.method !== 'POST') return new Response(null, { status: 405 });
  let body: RpcReq | RpcReq[];
  try { body = await req.json(); } catch { return Response.json(rpcErr(null, -32700, 'parse error'), { status: 400 }); }
  if (!(await tokenStillValid(env, who))) return Response.json({ error: 'key revoked' }, { status: 401 });   // a revoked key stops working at once, OAuth sessions included
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => mcpHandle(env, m, who)))).filter(Boolean);
    return out.length ? Response.json(out) : new Response(null, { status: 202 });
  }
  const out = await mcpHandle(env, body, who);
  return out ? Response.json(out) : new Response(null, { status: 202 });
}

// ---------- OAuth: /authorize signs in with a read key ----------
const esc = (v: string) => v.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

function consentPage(d: Awaited<ReturnType<OAuthHelpers['describeConsent']>>, handle: string, kbName: string, error?: string): string {
  const origin = d.clientDomain ? `Công bố bởi <strong>${esc(d.clientDomain)}</strong>.` : 'Ứng dụng này tự đăng ký, tên chưa được xác minh.';
  const scopes = d.scope.map((x) => `<li>${esc(x)}</li>`).join('');
  return `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cấp quyền cho ${esc(d.clientName)}</title>
<style>body{font:16px/1.5 system-ui;max-width:28rem;margin:10vh auto;padding:0 1rem;color:#111}input,button{font:inherit;padding:.6rem .8rem;margin:.3rem 0}input{width:100%;box-sizing:border-box}button{cursor:pointer}.err{color:#b00020}</style>
<h1>Kho kiến thức dự án ${esc(kbName)}</h1>
<p><strong>${esc(d.clientName)}</strong> muốn đọc kho kiến thức dự án ${esc(kbName)}. ${origin} Token sẽ gửi tới <strong>${esc(d.redirectHost)}</strong>.</p>
${d.redirectIsLoopback ? '<p><strong>Quyền sẽ gửi tới một ứng dụng trên máy này.</strong> Chỉ tiếp tục nếu anh vừa mở đăng nhập từ ứng dụng đó.</p>' : ''}
<p>Quyền: <ul>${scopes}</ul></p>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post">
  <input type="hidden" name="handle" value="${esc(handle)}">
  <input type="password" name="passphrase" placeholder="Khoá đọc của dự án ${esc(kbName)}" autocomplete="current-password" required autofocus>
  <button name="decision" value="approve">Cho phép</button>
  <button name="decision" value="deny" formnovalidate>Từ chối</button>
</form></html>`;
}

async function authorize(req: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const kbName = env.KB_NAME ?? 'dự án';
  const text = (msg: string, status = 400) => new Response(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  try {
    if (req.method === 'GET') {
      const r = await oauth.parseAuthRequest(req);
      const details = await oauth.describeConsent(r);
      const consent = await oauth.beginConsent(r);
      consent.headers.set('Content-Type', 'text/html; charset=utf-8');
      consent.headers.set('Content-Security-Policy', PAGE_CSP);
      return new Response(consentPage(details, consent.handle, kbName), { headers: consent.headers });
    }
    if (req.method !== 'POST') return text('method not allowed', 405);
    const form = await req.formData();
    const handle = String(form.get('handle') ?? '');
    if (form.get('decision') !== 'approve') {
      const denied = await oauth.denyConsent(req, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const who = await readerFromKey(env, String(form.get('passphrase') ?? ''));
    if (!who) {
      const r = await oauth.parseAuthRequest(req).catch(() => null);
      if (!r) return text('Phiên hết hạn, hãy bắt đầu lại từ ứng dụng.');
      const details = await oauth.describeConsent(r);
      const h = new Headers({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': PAGE_CSP });
      return new Response(consentPage(details, handle, kbName, 'Khoá không đúng hoặc đã bị thu hồi.'), { status: 401, headers: h });
    }
    const approved = await oauth.approveConsent(req, handle, { scope: ['mcp:read'] });
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request, userId: who.label, metadata: { label: who.label }, scope: approved.request.scope, props: { label: who.label, tokenHash: who.tokenHash },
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

/** Identity of an OAuth MCP session, from the props written at sign-in. */
const whoFromProps = (props: unknown): Who | null => {
  const p = props as { label?: unknown; tokenHash?: unknown } | null;
  return typeof p?.label === 'string' ? { label: p.label, tokenHash: typeof p.tokenHash === 'string' ? p.tokenHash : null } : null;
};

const makeProvider = (baseUrl: string) => new OAuthProvider<Env>({
  apiRoute: '/mcp',
  apiHandler: { fetch: (req: Request, env: Env, ctx: ExecutionContext & { props?: unknown }) => {
    const who = whoFromProps(ctx.props);
    return who ? mcpRequest(env, req, who) : Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 }));
  } },
  defaultHandler: {
    fetch: (req: Request, env: Env, ctx: ExecutionContext) => (new URL(req.url).pathname === '/authorize' ? authorize(req, env) : app.fetch(req, env, ctx)),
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

export { app, mcpHandle, mcpRequest, consentPage, whoFromProps };

// A read key (or the admin key) as a fixed header works on /mcp directly, for clients that cannot run the OAuth flow;
// everything else goes through the OAuth provider.
export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (new URL(req.url).pathname === '/mcp') {
      const who = await readerFromKey(env, bearer(req));
      if (who) return mcpRequest(env, req, who);
    }
    provider ??= makeProvider(env.BASE_URL);
    return provider.fetch(req, env, ctx);
  },
};
