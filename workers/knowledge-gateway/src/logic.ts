// Pure helpers for the knowledge gateway: no bindings, so they are unit-tested directly.
//
// Key layout (astraler-pm-knowledge-base: ai-search/rules.md): a short document is one item, `co/pm/std/prd-guideline.md`;
// a long one is split into parts `co/pm/std/prd-guideline/01-context.md`, `02-….md`, … Every part starts
// with a header block: `# <title> — <section>` and `> **<type> · <scope> · v<version> · <status> · <date> · part i/n**` (`phần i/n` before 2026-11-19).

export type Filter = Record<string, unknown>;

/** `co/pm/` → { $gte: 'co/pm/', $lt: 'co/pm0' }: every folder under the prefix (filters match folder exactly otherwise). */
export function folderRange(prefix: string): Filter {
  const p = prefix.endsWith('/') ? prefix : prefix + '/';
  return { $gte: p, $lt: p.slice(0, -1) + '0' };
}

const PART_RE = /^\d{2,}-[^/]+\.md$/; // 01-…, and 100-… once a document passes 99 parts

/** The document a key belongs to: a part maps to `<folder>.md`, a single file to itself. */
export function docOf(key: string): string {
  const i = key.lastIndexOf('/');
  const base = key.slice(i + 1);
  return i > 0 && PART_RE.test(base) ? key.slice(0, i) + '.md' : key;
}

export function isPart(key: string): boolean {
  return PART_RE.test(key.slice(key.lastIndexOf('/') + 1));
}

/** Keys that make up a document, in reading order. */
export function partsOf(doc: string, keys: string[]): string[] {
  if (keys.includes(doc)) return [doc];
  const folder = doc.replace(/\.md$/, '') + '/';
  const n = (k: string) => parseInt(k.slice(folder.length), 10);
  return keys.filter((k) => k.startsWith(folder) && PART_RE.test(k.slice(folder.length))).sort((a, b) => n(a) - n(b));
}

/** Normalise a scope argument: 'company' → 'co/', 'spark' or 'project:spark' → 'prj/spark/', a path stays a path. */
export function scopePrefix(scope?: string): string | undefined {
  const s = (scope ?? '').trim();
  if (!s) return undefined;
  if (s === 'company' || s === 'co') return 'co/';
  if (s.startsWith('co/') || s.startsWith('prj/')) return s.endsWith('/') ? s : s + '/';
  const m = /^(?:project:)?([a-z0-9][a-z0-9-]*)$/.exec(s);
  return m ? `prj/${m[1]}/` : undefined;
}

export interface SearchArgs { q?: string; scope?: string; file_path?: string; k?: number; include_old_versions?: boolean; mode?: string }

/** The metadata filter for a search. `file_path` wins over `scope`. */
export function buildFilters(a: SearchArgs): Filter {
  const f: Filter = {};
  if (!a.include_old_versions) f.is_latest = true;
  if (a.file_path) {
    const doc = docOf(a.file_path);
    f.folder = folderRange(doc.replace(/\.md$/, '') + '/');
  } else {
    const p = scopePrefix(a.scope);
    if (p) f.folder = folderRange(p);
  }
  return f;
}

// Every search states its own thresholds, so an instance setting cannot silently empty it. The reranker
// (bge-reranker-base) scores short "What is X?" questions at 0.06-0.18, and the instance score_threshold 0.4 then
// cut every hit (App Inception, 2026-11-19). Reranking itself stays as the instance sets it.
export function searchOptions(a: SearchArgs, k: number): Record<string, unknown> {
  const retrieval: Record<string, unknown> = { filters: buildFilters(a), max_num_results: Math.min(50, k * 3), match_threshold: 0.3, keyword_match_mode: 'or' };
  if (a.mode === 'semantic') retrieval.retrieval_type = 'vector';
  if (a.mode === 'keyword') retrieval.retrieval_type = 'keyword';
  return { retrieval, reranking: { match_threshold: 0 } };
}

export interface Header { title: string; section: string; label: string }

/** Read the header block AI Search keeps at the top of every part. */
export function parseHeader(text: string): Header {
  const lines = text.split('\n');
  const h1 = (lines.find((l) => l.startsWith('# ')) ?? '').slice(2).trim();
  const cut = h1.lastIndexOf(' — ');   // titles can contain ' — ' themselves; the section is after the last one
  const label = (lines.find((l) => l.startsWith('> **')) ?? '').replace(/^> \*\*|\*\*$/g, '').trim();
  return cut < 0 ? { title: h1, section: '', label } : { title: h1.slice(0, cut), section: h1.slice(cut + 3), label };
}

export interface Chunk { id: string; score: number; text: string; item: { key: string; metadata?: Record<string, unknown>; timestamp?: number } }

/** Keep at most `perDoc` chunks from one document, so one long document cannot fill every slot. */
export function diversify(chunks: Chunk[], k: number, perDoc = 2): Chunk[] {
  const seen = new Map<string, number>();
  const out: Chunk[] = [];
  for (const c of chunks) {
    const d = docOf(c.item.key);
    const n = seen.get(d) ?? 0;
    if (n >= perDoc) continue;
    seen.set(d, n + 1);
    out.push(c);
    if (out.length >= k) break;
  }
  return out;
}

/** The body of a chunk without the header block, for a short snippet. */
export function snippet(text: string, n = 320): string {
  const body = text.split('\n').filter((l) => !l.startsWith('# ') && !l.startsWith('> ')).join(' ');
  const s = body.replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function clampK(k: unknown, def = 8, max = 30): number {
  const n = Math.floor(Number(k));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : def;
}
