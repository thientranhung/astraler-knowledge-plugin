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

/** The metadata filter for a search. `file_path` wins over `scope`. `prefix` overrides the scope's folder
 * (null: no folder filter, for a scope that names a whole instance such as 'inside'). */
export function buildFilters(a: SearchArgs, prefix?: string | null, web = false): Filter {
  // A website instance has no is_latest (a page is always the current one) and no key folders: its items are
  // page addresses, and the `folder` of an item is the address itself.
  // (A filter value may hold 64 bytes at most, less than a page address: a search inside one page is filtered
  // on the results instead, in searchKnowledge.)
  if (web) return {};
  const f: Filter = {};
  if (!a.include_old_versions) f.is_latest = true;
  if (a.file_path) {
    const doc = docOf(a.file_path);
    f.folder = folderRange(doc.replace(/\.md$/, '') + '/');
  } else {
    const p = prefix === null ? undefined : prefix ?? scopePrefix(a.scope);
    if (p) f.folder = folderRange(p);
  }
  return f;
}

// ---------- instances: one Worker, several AI Search instances in the namespace (2026-11-25) ----------
// kb-mobile holds company and project knowledge; kb-inside holds Astraler's internal how-to (Jira, Confluence)
// under co/inside/…. ROUTES (a Worker var) sends key prefixes to an instance: "co/inside/=kb-inside"; any other
// key belongs to the default instance (INSTANCE).

// A third field, "co/team-pm-records/=kb-team-pm-records=separate", keeps an instance out of broad searches (2026-12-28):
// 'company', a parent folder and no scope skip it; its own scope name ('team-pm-records'), a folder inside it and a file_path reach it.

export interface Route { prefix: string; instance: string; separate?: true }

export function parseRoutes(s?: string): Route[] {
  return (s ?? '').split(',').map((x) => x.trim()).filter(Boolean).flatMap((x) => {
    const [p, i, flag] = x.split('=').map((y) => y.trim());
    return p && i ? [{ prefix: p.endsWith('/') ? p : p + '/', instance: i, ...(flag === 'separate' ? { separate: true as const } : {}) }] : [];
  });
}

/** The instance that holds a key (or a document path). */
export function instanceOfKey(key: string, routes: Route[], def: string): string {
  return routes.find((r) => key.startsWith(r.prefix))?.instance ?? def;
}

/** Every instance this Worker serves: the default first, then the routed ones. */
export function allInstances(routes: Route[], def: string): string[] {
  return [...new Set([def, ...routes.map((r) => r.instance)])];
}

/** A scope that names a routed instance by its short name: 'inside' → 'kb-inside'. Checked before project
 * slugs, so no project may be called 'inside'. */
export function instanceScope(scope: string | undefined, routes: Route[]): string | undefined {
  const s = (scope ?? '').trim();
  return s ? routes.find((r) => r.instance === `kb-${s}`)?.instance : undefined;
}

export interface Target { instance: string; prefix: string | null; web?: boolean }

// ---------- website instances (2026-12-10) ----------
// An instance can index a documentation site instead of uploaded parts (AI Search "website" source): its item keys
// are page addresses, a page is one item, and there is no header block. WEB (a Worker var) names them:
// "spark=kb-spark-web=https://spark-docs.astraler.com/" is: the scope 'spark' also searches kb-spark-web, and a key
// that starts with that address lives there.
export interface Web { scope: string; instance: string; prefix: string }
export function parseWeb(s?: string): Web[] {
  return (s ?? '').split(',').map((x) => x.trim()).filter(Boolean).flatMap((x) => {
    const i = x.indexOf('='), j = x.indexOf('=', i + 1);
    const [scope, instance, prefix] = i > 0 && j > i ? [x.slice(0, i).trim(), x.slice(i + 1, j).trim(), x.slice(j + 1).trim()] : ['', '', ''];
    return scope && instance && /^https:\/\//.test(prefix) ? [{ scope, instance, prefix }] : [];
  });
}
export const isUrl = (key: string) => /^https?:\/\//.test(key);
export const webOfKey = (key: string, webs: Web[]) => webs.find((w) => key.startsWith(w.prefix));

/** A page title from its address when the chunk has none: ".../mobile-app/coins-and-subscriptions/" → "Coins and subscriptions". */
export function titleOfUrl(url: string): string {
  const seg = url.replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').pop() ?? '';
  const t = decodeURIComponent(seg).replace(/\.html?$/, '').replace(/[-_]+/g, ' ').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : url;
}
/** A stored website page is the page's HTML. This turns its <article> (else <main>, else <body>) into plain
 * markdown: headings, lists, tables, code and http links survive; navigation, scripts and icons do not. It is a small
 * converter for reading a page whole, not what the index was built from (AI Search converts pages itself). */
export function htmlToMarkdown(html: string): string {
  if (!/<(?:!doctype|html|body|article|main)\b/i.test(html)) return html;
  const pick = (tag: string) => new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*)</${tag}>`, 'i').exec(html)?.[1];
  let s = pick('article') ?? pick('main') ?? pick('body') ?? html;
  const ent: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  const decode = (t: string) => t.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ent[e.toLowerCase()] ?? m);
  const text = (t: string) => decode(t.replace(/<[^>]+>/g, '')).replace(/\u200b/g, '');
  const keep: string[] = [];
  const hold = (t: string) => `\u0000${keep.push(t) - 1}\u0000`;
  s = s.replace(/<(script|style|svg|nav|button|template|noscript)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\b[^>]*class=["']?[^"'>]*hash-link[^>]*>[\s\S]*?<\/a>/gi, '')
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, c: string) => hold('\n\n```\n' + text(c.replace(/<br\s*\/?>/gi, '\n')).trimEnd() + '\n```\n\n'))
    .replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_, t: string) => {
      // A minified page leaves out </tr>, </td> and </th> (optional in HTML), so rows and cells are cut at their opening tags.
      const rows = t.split(/<tr\b[^>]*>/i).slice(1).map((r) =>
        r.split(/<t[hd]\b[^>]*>/i).slice(1).map((c) => text(c.replace(/<br\s*\/?>/gi, ' ').replace(/<(?:p|li|div)\b[^>]*>/gi, ' ')).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim())).filter((r) => r.length);
      if (!rows.length) return '';
      const line = (r: string[]) => '| ' + r.join(' | ') + ' |';
      return hold('\n\n' + [line(rows[0]), '|' + rows[0].map(() => ' --- |').join(''), ...rows.slice(1).map(line)].join('\n') + '\n\n');
    })
    .replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, c: string) => hold('`' + text(c) + '`'))
    .replace(/<a\b[^>]*href=["']?(https?:\/\/[^"'\s>]+)["']?[^>]*>([\s\S]*?)<\/a>/gi, (_, u: string, t: string) => `[${text(t).trim()}](${u})`)
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n: string, t: string) => `\n\n${'#'.repeat(Number(n))} ${text(t).replace(/\s+/g, ' ').trim()}\n\n`)
    .replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, _t, t: string) => `**${t.trim()}**`)
    .replace(/<li\b[^>]*>/gi, '\n- ').replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(p|div|section|header|footer|ul|ol|blockquote|details|summary|figure|figcaption|hr)\b[^>]*>/gi, '\n\n');
  s = text(s).split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n');
  s = s.replace(/\u0000(\d+)\u0000/g, (_, i: string) => keep[Number(i)]);
  return s.replace(/\n-\s*\n+(?=\S)/g, '\n- ').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

/** Docusaurus leaves "[​](#id "Direct link to …")" after each heading: noise in a result. */
export const stripAnchors = (text: string) => text.replace(/\[\u200b?\]\(#[^)]*\)/g, '');
/** The heading a chunk opens with, as its section. A heading further down belongs to the text after it, so a chunk
 * that starts mid-section has none. */
export function firstHeading(text: string): string {
  const first = stripAnchors(text).split('\n').find((l) => l.trim()) ?? '';
  const m = /^#{1,6}\s+(.+)$/.exec(first.trim());
  return m ? m[1].replace(/\\([.()\[\]#*_-])/g, '$1').trim() : '';
}

/** Where one search, or one listing, goes: each instance with the folder to filter on (null: none).
 * - file_path: the instance that holds it;
 * - 'inside' (a routed instance's short name): that instance, whole;
 * - a folder inside a routed prefix (co/inside/jira/…): that instance;
 * - a folder that contains routed prefixes ('company' = co/): the default and those instances;
 * - any other folder or project: the default;
 * - no scope: every instance.
 * A `separate` route is reached only by the first three. */
export function targets(a: { scope?: string; file_path?: string }, routes: Route[], def: string, webs: Web[] = []): Target[] {
  const web = (ws: Web[]): Target[] => [...new Set(ws.map((w) => w.instance))].map((instance) => ({ instance, prefix: null, web: true }));
  if (a.file_path && isUrl(a.file_path)) return web(webs.filter((w) => a.file_path!.startsWith(w.prefix)));
  if (a.file_path) return [{ instance: instanceOfKey(docOf(a.file_path), routes, def), prefix: null }];
  const whole = instanceScope(a.scope, routes);
  if (whole) return [{ instance: whole, prefix: null }];
  const p = scopePrefix(a.scope);
  const shared = routes.filter((r) => !r.separate);
  if (!p) return [...allInstances(shared, def).map((instance) => ({ instance, prefix: null })), ...web(webs)];
  const slug = /^prj\/([^/]+)\/$/.exec(p)?.[1];   // a whole project: its uploaded knowledge and its documentation site
  if (slug) return [{ instance: def, prefix: p }, ...web(webs.filter((w) => w.scope === slug))];
  const inside = routes.find((r) => p.startsWith(r.prefix));
  if (inside) return [{ instance: inside.instance, prefix: p }];
  const under = [...new Set(shared.filter((r) => r.prefix.startsWith(p)).map((r) => r.instance))];
  return [{ instance: def, prefix: p }, ...under.filter((i) => i !== def).map((instance) => ({ instance, prefix: p }))];
}

/** Results of several instances as one list, best score first. This holds only while every instance is created
 * with the same embedding model, chunking and reranking setting as kb-mobile: a reranked score (0.06-0.18 on short
 * questions) and a plain one (around 0.4-0.5) are not on one scale. Not measured across instances yet. */
export function mergeChunks(lists: Chunk[][]): Chunk[] {
  return lists.flat().sort((x, y) => y.score - x.score);
}

// Every search states its own thresholds, so an instance setting cannot silently empty it. The reranker
// (bge-reranker-base) scores short "What is X?" questions at 0.06-0.18, and the instance score_threshold 0.4 then
// cut every hit (App Inception, 2026-11-19). Reranking itself stays as the instance sets it.
export function searchOptions(a: SearchArgs, k: number, prefix?: string | null, web = false): Record<string, unknown> {
  const retrieval: Record<string, unknown> = { filters: buildFilters(a, prefix, web), max_num_results: Math.min(50, k * 3), match_threshold: 0.3, keyword_match_mode: 'or' };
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

/** A part taken from a Confluence page names it in its `> Source:` line (prepare.py, common.confluence_ref):
 *  `… · Confluence: page_id=123 version=7 url=https://…`. The version is the page version that was indexed. */
export interface ConfluenceRef { page_id: string; version: string; url: string }
export function parseConfluence(text: string): ConfluenceRef | null {
  const line = text.split('\n').find((l) => l.startsWith('> Source:') && l.includes('Confluence: page_id='));
  const m = line?.match(/Confluence: page_id=(\d+) version=(\S+)(?: url=(\S+))?/);
  return m ? { page_id: m[1], version: m[2], url: m[3] ?? '' } : null;
}
/** What a client does with such a part. Short: it is repeated in results; the full rule is in the server instructions. */
export const CONFLUENCE_RULE = 'Confluence is the source of truth; this knowledge base is an index and can lag. Before answering from a part with confluence_page_id, read that page\'s current version number with your Atlassian tool that reads a Confluence page (getConfluenceContent, or what your connector calls it; page id = confluence_page_id, site = the host of its url). Same as confluence_version: answer from here. Newer: read the page on Confluence and answer from it, noting "knowledge base lags: indexed vX, Confluence vY". Not found or no permission: say so, do not answer from the indexed copy. No Atlassian tool: answer from here, warn it may be out of date, give the url.';
export function confluenceLine(c: ConfluenceRef): string {
  return `confluence_page_id ${c.page_id} · confluence_version ${c.version}${c.url ? ` · url ${c.url}` : ''}`;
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
  const body = stripAnchors(text).split('\n').filter((l) => !l.startsWith('# ') && !l.startsWith('> ')).join(' ');
  const s = body.replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function clampK(k: unknown, def = 8, max = 30): number {
  const n = Math.floor(Number(k));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, max) : def;
}

// ---------- index health ----------
// An item's index status is not the document's own status (draft, final): 'outdated' means the source changed after
// the item was indexed and the new version did not get in (in December 2026: the account's ingestion quota ran
// out, so four pages of a documentation site stayed on an old copy and nothing said so); 'error' means indexing failed.
export const STALE_STATUSES = ['outdated', 'error'];
export const isStale = (status?: string) => STALE_STATUSES.includes(String(status ?? ''));
/** The warning a reader gets with an item whose indexed copy is not the current source; '' when the item is fine. */
export function staleNote(key: string, status?: string, error?: string): string {
  if (!isStale(status)) return '';
  const why = String(error ?? '').trim() || 'no reason given';
  const what = status === 'outdated'
    ? `OUT OF DATE: the source changed after this copy was indexed, and the new version could not be indexed (${why}). This is the old copy.`
    : `NOT INDEXED PROPERLY (${why}): this copy may be old or incomplete.`;
  const where = isUrl(key) ? `Read the current page at ${key}` : 'Ask the knowledge admin for the current version';
  return `${what} ${where}, and say in your answer that the knowledge base copy is out of date.`;
}

/** AI Search refuses every search once the account's monthly query allowance is used (error 7069). */
export const isQuotaError = (e: unknown) => /quota_exceeded/i.test(e instanceof Error ? e.message : String(e));
export const QUOTA_MESSAGE = 'Search is unavailable: Astraler knowledge has used its monthly search allowance on Cloudflare AI Search ' +
  '(monthly_query_quota_exceeded). This is not a sign-in problem; reconnecting or retrying will not help, and it stays so until the ' +
  'allowance resets next month or the admin changes the plan. Reading still works: call list_documents (with a scope such as a project ' +
  "slug or 'company') to find a document, then get_document with its file_path, or get_section with an id you already have. " +
  'Tell the user that search is down for this reason.';
