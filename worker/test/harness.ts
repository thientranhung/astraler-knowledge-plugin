// Test harness: real SQLite with FTS5 (node:sqlite) behind a D1-shaped wrapper, in-memory R2, fake Workers AI and fake Vectorize.
// Vectorize and Workers AI have no local simulator (wrangler marks both as remote-only), so the tests use simple in-memory fakes.
// There is one project per instance, so there are no namespaces to leak between.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Env } from '../src/index';

const DIM = 64;
export function fakeEmbed(text: string): number[] {
  const v = new Array(DIM).fill(0);
  for (const tok of text.toLowerCase().normalize('NFC').split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 1)) {
    let h = 2166136261;
    for (const ch of tok) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
    v[h % DIM] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}
const cos = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

export class FakeVectorize {
  store = new Map<string, { values: number[] }>();
  async upsert(vs: { id: string; values: number[] }[]) { for (const v of vs) this.store.set(v.id, { values: v.values }); return { mutationId: 'm' }; }
  async deleteByIds(ids: string[]) { ids.forEach((i) => this.store.delete(i)); return { mutationId: 'm' }; }
  async describe() { return { vectorsCount: this.store.size } as any; }
  async query(v: number[], o: { topK?: number } = {}) {
    const matches = [...this.store.entries()].map(([id, x]) => ({ id, score: cos(v, x.values) })).sort((a, b) => b.score - a.score).slice(0, o.topK ?? 5);
    return { matches, count: matches.length };
  }
}
const fakeAi = { async run(_m: string, i: { text: string[] }) { return { data: i.text.map(fakeEmbed) }; } };

const MIG = join(__dirname, '..', 'migrations');
export const migrationFiles = () => readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort();
export function splitSql(sql: string): string[] {
  const noComments = sql.split('\n').map((l) => l.replace(/\s*--.*$/, '')).filter((l) => l.trim()).join('\n');   // migrations hold no '--' inside string literals
  return noComments.split(/;[ \t]*\n+(?=(?:CREATE|ALTER) )/).map((s) => s.trim().replace(/;$/, '')).filter(Boolean);
}
export async function applyMigration(db: D1Database, file: string) {
  for (const stmt of splitSql(readFileSync(join(MIG, file), 'utf8'))) await db.prepare(stmt).run();
}

// D1-shaped wrapper over node:sqlite: the SQL (FTS5, triggers, constraints) is the real thing; only the API is adapted.
class Stmt {
  constructor(private db: DatabaseSync, readonly sql: string, private args: unknown[] = []) {}
  // like D1, bind() returns a NEW statement: a prepared statement bound many times (one per row in a batch) must not share arguments
  bind(...a: unknown[]) { return new Stmt(this.db, this.sql, a.map((x) => (x instanceof ArrayBuffer ? new Uint8Array(x) : x === undefined ? null : x))); }
  async first<T>() { return ((this.db.prepare(this.sql).get(...(this.args as any[])) as T | undefined) ?? null); }
  async all<T>() { return { results: this.db.prepare(this.sql).all(...(this.args as any[])) as T[] }; }
  async run() { const r = this.db.prepare(this.sql).run(...(this.args as any[])); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; }
  exec() { const r = this.db.prepare(this.sql).run(...(this.args as any[])); return r; }
}
export function fakeD1(): D1Database {
  const db = new DatabaseSync(':memory:');
  return {
    prepare: (sql: string) => new Stmt(db, sql),
    async batch(stmts: Stmt[]) {
      db.exec('BEGIN');
      try { const out = stmts.map((s) => s.exec()); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  } as unknown as D1Database;
}
export function fakeR2() {
  const m = new Map<string, unknown>();
  return { m, async put(k: string, v: unknown) { m.set(k, v); }, async get(k: string) { return m.has(k) ? { body: m.get(k), arrayBuffer: async () => new ArrayBuffer(0) } : null; }, async delete(k: string) { m.delete(k); } };
}

export async function makeEnv(overrides: Record<string, unknown> = {}) {
  const DB = fakeD1();
  for (const f of migrationFiles()) await applyMigration(DB, f);
  const vectors = new FakeVectorize();
  const env = { DB, RAW: fakeR2(), VECTORS: vectors, AI: fakeAi, API_KEY: 'admin-key', BASE_URL: 'https://lumo.kb.test', KB_KIND: 'project', KB_NAME: 'Lumo', KB_DESCRIPTION: 'Second brain of the Lumo app: PRDs, cards, decisions, open issues, taxonomy.', ...overrides } as unknown as Env;
  return { env, vectors, DB };
}

/** The real route code behind a plain HTTP port, with SQLite and the fakes above. For trying a client (knowledge.py, admin.mjs) without Cloudflare. */
export async function startHttp(port = 0) {
  const { createServer } = await import('node:http');
  const { app, default: worker } = await import('../src/index');
  const { env, vectors, DB } = await makeEnv();
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []; for await (const c of req) chunks.push(c as Buffer);
    const rq = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers as any, body: ['GET', 'HEAD'].includes(req.method!) ? undefined : Buffer.concat(chunks) });
    // /mcp goes through the real default export (fixed Bearer read key); the OAuth sign-in flow itself is not simulated
    const r = new URL(rq.url).pathname === '/mcp' ? await worker.fetch(rq, env, {} as ExecutionContext) : await app.fetch(rq, env);
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' }); res.end(await r.text());
  }).listen(port);
  return { server, env, vectors, DB, url: `http://127.0.0.1:${(server.address() as any).port}` };
}
