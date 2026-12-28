import { describe, expect, it } from 'vitest';
import { allInstances, buildFilters, firstHeading, instanceOfKey, instanceScope, mergeChunks, parseRoutes, parseWeb, snippet, targets, titleOfUrl, type Chunk } from '../src/logic';
import { mcpHandle, type Env } from '../src/mcp';
import { isQuotaError, QUOTA_MESSAGE, staleNote } from '../src/logic';

const routes = parseRoutes('co/jira/=kb-inside, co/confluence=kb-inside');

describe('routes', () => {
  it('parses the ROUTES var', () => {
    expect(routes).toEqual([{ prefix: 'co/jira/', instance: 'kb-inside' }, { prefix: 'co/confluence/', instance: 'kb-inside' }]);
    expect(parseRoutes(undefined)).toEqual([]);
    expect(parseRoutes(' , x , =y')).toEqual([]);
  });
  it('finds the instance of a key', () => {
    expect(instanceOfKey('co/jira/boards/02-x.md', routes, 'kb-mobile')).toBe('kb-inside');
    expect(instanceOfKey('co/pm/std/prd-guideline.md', routes, 'kb-mobile')).toBe('kb-mobile');
    expect(instanceOfKey('co/jirax/a.md', routes, 'kb-mobile')).toBe('kb-mobile');
    expect(allInstances(routes, 'kb-mobile')).toEqual(['kb-mobile', 'kb-inside']);
  });
  it("reads 'inside' as an instance, not a project", () => {
    expect(instanceScope('inside', routes)).toBe('kb-inside');
    expect(instanceScope('spark', routes)).toBeUndefined();
    expect(instanceScope('inside', [])).toBeUndefined();
  });
});

describe('targets', () => {
  const t = (a: { scope?: string; file_path?: string }) => targets(a, routes, 'kb-mobile');
  it('sends each scope to the right instances', () => {
    expect(t({ scope: 'inside' })).toEqual([{ instance: 'kb-inside', prefix: null }]);
    expect(t({ scope: 'co/jira/boards' })).toEqual([{ instance: 'kb-inside', prefix: 'co/jira/boards/' }]);
    expect(t({ scope: 'spark' })).toEqual([{ instance: 'kb-mobile', prefix: 'prj/spark/' }]);
    expect(t({ scope: 'co/pm/' })).toEqual([{ instance: 'kb-mobile', prefix: 'co/pm/' }]);
    expect(t({ scope: 'company' })).toEqual([{ instance: 'kb-mobile', prefix: 'co/' }, { instance: 'kb-inside', prefix: 'co/' }]);
    expect(t({})).toEqual([{ instance: 'kb-mobile', prefix: null }, { instance: 'kb-inside', prefix: null }]);
    expect(t({ scope: 'spark', file_path: 'co/confluence/spaces.md' })).toEqual([{ instance: 'kb-inside', prefix: null }]);
  });
  it('with no routes behaves as before', () => {
    expect(targets({ scope: 'company' }, [], 'kb-mobile')).toEqual([{ instance: 'kb-mobile', prefix: 'co/' }]);
    expect(targets({ scope: 'inside' }, [], 'kb-mobile')).toEqual([{ instance: 'kb-mobile', prefix: 'prj/inside/' }]);
  });
  it('keeps a separate route out of broad searches', () => {
    const rs = parseRoutes('co/inside/=kb-inside,co/team-pm/=kb-team-pm,co/team-pm-records/=kb-team-pm-records=separate');
    const s = (a: { scope?: string; file_path?: string }) => targets(a, rs, 'kb-mobile').map((x) => x.instance);
    expect(s({})).toEqual(['kb-mobile', 'kb-inside', 'kb-team-pm']);
    expect(s({ scope: 'company' })).toEqual(['kb-mobile', 'kb-inside', 'kb-team-pm']);
    expect(targets({ scope: 'team-pm-records' }, rs, 'kb-mobile')).toEqual([{ instance: 'kb-team-pm-records', prefix: null }]);
    expect(s({ file_path: 'co/team-pm-records/archive/jira-101.md' })).toEqual(['kb-team-pm-records']);
    expect(targets({ scope: 'team-pm' }, rs, 'kb-mobile')).toEqual([{ instance: 'kb-team-pm', prefix: null }]);
    expect(targets({ scope: 'co/team-pm/sop/' }, rs, 'kb-mobile')).toEqual([{ instance: 'kb-team-pm', prefix: 'co/team-pm/sop/' }]);
    expect(s({ file_path: 'co/team-pm/sop/daci-process-flow.md' })).toEqual(['kb-team-pm']);
  });
  it('merges by score', () => {
    const c = (key: string, score: number): Chunk => ({ id: key, score, text: '', item: { key } });
    expect(mergeChunks([[c('a', .5), c('b', .3)], [c('x', .9)]]).map((z) => z.item.key)).toEqual(['x', 'a', 'b']);
  });
});

// A fake namespace: each instance answers with its own items and remembers the folder filter it got.
function fakeEnv(data: Record<string, { key: string; score: number }[]>, fail: string[] = []) {
  const calls: { instance: string; folder: unknown }[] = [];
  const pause = () => new Promise((r) => setTimeout(r, Math.random() * 5));   // interleave concurrent calls
  const AI_SEARCH = {
    get: (name: string) => ({
      async search(o: any) {
        await pause();
        if (fail.includes(name)) throw new Error(`instance ${name} not found`);
        calls.push({ instance: name, folder: o.ai_search_options.retrieval.filters.folder });
        return { chunks: (data[name] ?? []).map((d) => ({ id: d.key, score: d.score, text: `# T — S\n\n> **x**\n\nbody ${name}`, item: { key: d.key } })) };
      },
      items: {
        async list() {
          await pause();
          if (fail.includes(name)) throw new Error(`instance ${name} not found`);
          return { result: (data[name] ?? []).map((d) => ({ id: name + ':' + d.key, key: d.key })) };
        },
        get: (id: string) => ({ download: async () => ({ body: new Response(`text of ${id}`).body! }) }),
      },
    }),
  };
  const env = { AI_SEARCH, INSTANCE: 'kb-mobile', INSTANCES: 'kb-mobile,kb-inside', ROUTES: 'co/inside/=kb-inside' } as unknown as Env;
  return { env, calls };
}

const call = (env: Env, name: string, args: Record<string, unknown>, id = 1) =>
  mcpHandle(env, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) as Promise<any>;

describe('the Worker across instances', () => {
  const data = {
    'kb-mobile': [{ key: 'co/pm/std/prd-guideline.md', score: 0.6 }, { key: 'prj/spark/src/a.md', score: 0.5 }],
    'kb-inside': [{ key: 'co/inside/jira/boards.md', score: 0.8 }, { key: 'co/guide/steps/01-intro.md', score: 0.1 }],
  };
  it('finds a key whose prefix ROUTES does not list in the instance that has it', async () => {
    const { env } = fakeEnv(data);
    const r = await call(env, 'get_section', { id: 'co/guide/steps/01-intro.md' });
    expect(r.result.content[0].text).toBe('text of kb-inside:co/guide/steps/01-intro.md');
    const d = await call(env, 'get_document', { file_path: 'co/guide/steps.md' });
    expect(d.result.content[0].text).toContain('text of kb-inside:co/guide/steps/01-intro.md');
    const { env: env2, calls } = fakeEnv(data);
    await call(env2, 'search_knowledge', { q: 'x', file_path: 'co/guide/steps.md' });
    expect(calls.map((z) => z.instance)).toEqual(['kb-inside']);
  });
  it('searches both for company and merges by score', async () => {
    const { env, calls } = fakeEnv(data);
    const r = await call(env, 'search_knowledge', { q: 'how to make a board', scope: 'company' });
    const text = r.result.content[0].text as string;
    expect(text.indexOf('co/inside/jira/boards.md')).toBeLessThan(text.indexOf('co/pm/std/prd-guideline.md'));
    expect(calls.map((z) => z.instance).sort()).toEqual(['kb-inside', 'kb-mobile']);
  });
  it("searches only kb-inside for 'inside', with no folder filter", async () => {
    const { env, calls } = fakeEnv(data);
    await call(env, 'search_knowledge', { q: 'board', scope: 'inside' });
    expect(calls).toEqual([{ instance: 'kb-inside', folder: undefined }]);
  });
  it('reads a section from the instance its key belongs to', async () => {
    const { env } = fakeEnv(data);
    const r = await call(env, 'get_section', { id: 'co/inside/jira/boards.md' });
    expect(r.result.content[0].text).toBe('text of kb-inside:co/inside/jira/boards.md');
  });
  it('keeps the other instance when one fails', async () => {
    const { env } = fakeEnv(data, ['kb-inside']);
    const r = await call(env, 'search_knowledge', { q: 'prd' });
    expect(r.result.isError).toBe(false);
    expect(r.result.content[0].text).toContain('co/pm/std/prd-guideline.md');
    expect(r.result.content[0].text).toContain('Not searched: kb-inside');
    const only = await call(env, 'search_knowledge', { q: 'board', scope: 'inside' });
    expect(only.result.isError).toBe(true);
  });
  it('lists documents of both instances under co/', async () => {
    const { env } = fakeEnv(data);
    const r = await call(env, 'list_documents', { scope: 'company' });
    const t = r.result.content[0].text as string;
    expect(t).toContain('co/inside/jira/boards.md');
    expect(t).toContain('co/pm/std/prd-guideline.md');
    expect(t).not.toContain('prj/spark');
  });
  it('pins concurrent eval calls to their own _instance', async () => {
    const { env, calls } = fakeEnv(data);
    await Promise.all(Array.from({ length: 20 }, (_, i) =>
      call(env, 'search_knowledge', { q: 'x', _instance: i % 2 ? 'kb-inside' : 'kb-mobile', scope: i % 2 ? 'odd' : 'even' }, i)));
    expect(calls.length).toBe(20);
    for (const cl of calls) expect(cl.instance).toBe(JSON.stringify(cl.folder).includes('prj/odd/') ? 'kb-inside' : 'kb-mobile');
  });
});

describe('parts taken from a Confluence page', () => {
  const head = (extra: string) => `# Guide — Scope\n\n> **Confluence page · Project Demo · v7 · final**\n> Source: Confluence · Owner: An${extra}\n\n## Scope\nThe limit is 12 items.`;
  const ref = ' · Confluence: page_id=4242 version=7 url=https://s.example/wiki/pages/viewpage.action?pageId=4242';
  let n = 0;
  function env(texts: Record<string, string>): Env {
    const keys = Object.keys(texts);
    const AI_SEARCH = { get: () => ({
      async search() { return { chunks: keys.map((key, i) => ({ id: key, score: 0.9 - i / 10, text: texts[key], item: { key, metadata: { version: '7' } } })) }; },
      items: { async list() { return { result: keys.map((key) => ({ id: key, key })) }; }, get: (id: string) => ({ download: async () => ({ body: new Response(texts[id]).body! }) }) },
    }) };
    return { AI_SEARCH, INSTANCE: `kb-cf-${++n}` } as unknown as Env;   // a name of its own: the item list is cached per instance
  }
  it('search shows the page id, the indexed version, the url and the rule, once', async () => {
    const r = await call(env({ 'prj/demo/src/guide/01-scope.md': head(ref), 'prj/demo/kn/cards/limits.md': head('') }), 'search_knowledge', { q: 'limit' });
    const text = r.result.content[0].text as string;
    expect(text).toContain('\n   confluence_page_id 4242 · confluence_version 7 · url https://s.example/wiki/pages/viewpage.action?pageId=4242\n');
    expect(text.match(/\n   confluence_page_id /g)!.length).toBe(1);   // only the result that has one
    expect(text.match(/Confluence is the source of truth/g)!.length).toBe(1);
  });
  it('search without such a part prints exactly as before', async () => {
    const r = await call(env({ 'prj/demo/kn/cards/limits.md': head('') }), 'search_knowledge', { q: 'limit' });
    const text = r.result.content[0].text as string;
    expect(text).not.toContain('onfluence_');
    expect(text).toMatch(/^1 results \(\d+ms\)\n\n1\. Guide › Scope\n   id prj\/demo\/kn\/cards\/limits\.md · document prj\/demo\/kn\/cards\/limits\.md · score 0\.900 · v7\n   ## Scope The limit is 12 items\.$/);
  });
  it('get_section and get_document end with the reference; other text is returned unchanged', async () => {
    const e = env({ 'prj/demo/src/guide/01-scope.md': head(ref), 'prj/demo/kn/cards/limits.md': head('') });
    const s = (await call(e, 'get_section', { id: 'prj/demo/src/guide/01-scope.md' })).result.content[0].text as string;
    expect(s.startsWith(head(ref))).toBe(true);
    expect(s).toContain('\n---\nconfluence_page_id 4242 · confluence_version 7 · url ');
    const d = (await call(e, 'get_document', { file_path: 'prj/demo/src/guide.md' })).result.content[0].text as string;
    expect(d).toContain('confluence_page_id 4242 · confluence_version 7');
    expect((await call(e, 'get_section', { id: 'prj/demo/kn/cards/limits.md' })).result.content[0].text).toBe(head(''));
  });
});

describe('a website instance (a project documentation site)', () => {
  const SITE = 'https://docs.example.com/';
  const webs = parseWeb(`demo=kb-demo-web=${SITE}`);
  const page = `${SITE}docs/app/limits-and-plans/`;
  it('parses WEB and ignores what is not an https address', () => {
    expect(webs).toEqual([{ scope: 'demo', instance: 'kb-demo-web', prefix: SITE }]);
    expect(parseWeb('a=b, x=y=ftp://z, =i=https://q/')).toEqual([]);
    expect(parseWeb(undefined)).toEqual([]);
  });
  it('adds the site to its project scope and to an unscoped search, and to nothing else', () => {
    const t = (a: { scope?: string; file_path?: string }) => targets(a, routes, 'kb-mobile', webs);
    expect(t({ scope: 'demo' })).toEqual([{ instance: 'kb-mobile', prefix: 'prj/demo/' }, { instance: 'kb-demo-web', prefix: null, web: true }]);
    expect(t({ scope: 'spark' })).toEqual([{ instance: 'kb-mobile', prefix: 'prj/spark/' }]);
    expect(t({ scope: 'prj/demo/kn/' })).toEqual([{ instance: 'kb-mobile', prefix: 'prj/demo/kn/' }]);
    expect(t({ scope: 'company' }).some((x) => x.web)).toBe(false);
    expect(t({ scope: 'inside' })).toEqual([{ instance: 'kb-inside', prefix: null }]);
    expect(t({}).at(-1)).toEqual({ instance: 'kb-demo-web', prefix: null, web: true });
    expect(t({ file_path: page })).toEqual([{ instance: 'kb-demo-web', prefix: null, web: true }]);
    expect(t({ file_path: 'https://other.example.com/x/' })).toEqual([]);
  });
  it('sends no is_latest and no key folder to a website instance', () => {
    expect(buildFilters({ scope: 'demo' }, null, true)).toEqual({});
    expect(buildFilters({ file_path: page }, null, true)).toEqual({});   // a filter value holds 64 bytes at most
    expect(buildFilters({ scope: 'demo' }, 'prj/demo/')).toHaveProperty('is_latest', true);
  });
  it('makes a title from an address and drops heading anchors', () => {
    expect(titleOfUrl(page)).toBe('Limits and plans');
    expect(titleOfUrl('https://docs.example.com/')).toBe('Docs.example.com');
    expect(firstHeading('\n### 3\\.4 Plans[\u200b](#34-plans "Direct link to 3.4 Plans")\n\nbody')).toBe('3.4 Plans');
    expect(firstHeading('the end of a section\n### 3.5 Next\n\nbody')).toBe('');
    expect(snippet('#### Plans[\u200b](#plans "Direct link to Plans")\n\nTwo plans exist.')).toBe('#### Plans Two plans exist.');
  });

  const body = '### 2. Limits[\u200b](#limits "Direct link to 2. Limits")\n\nThe limit is 12 items.';
  function env(meta: Record<string, unknown>) {
    const seen: { instance: string; filters: unknown }[] = [];
    const AI_SEARCH = { get: (name: string) => ({
      async search(o: any) {
        seen.push({ instance: name, filters: o.ai_search_options.retrieval.filters });
        return { chunks: name === 'kb-demo-web' ? [{ id: 'c1', score: 0.8, text: body, item: { key: page, metadata: meta } }] : [] };
      },
      items: { async list() { return { result: name === 'kb-demo-web' ? [{ id: 'i1', key: page, metadata: meta }] : [] }; }, get: () => ({ download: async () => ({ body: new Response(body).body! }) }) },
    }) };
    return { env: { AI_SEARCH, INSTANCE: 'kb-mobile', WEB: `demo=kb-demo-web=${SITE}` } as unknown as Env, seen };
  }
  const cfMeta = { version: '4.2.0', status: 'final', confluence_page_id: '4242', confluence_version: '7', confluence_url: 'https://s.example/wiki/spaces/D/pages/4242' };
  it('search prints the page address as id, and the Confluence line from the page meta tags', async () => {
    const { env: e, seen } = env(cfMeta);
    const text = (await call(e, 'search_knowledge', { q: 'limit', scope: 'demo' })).result.content[0].text as string;
    expect(seen).toEqual([{ instance: 'kb-mobile', filters: expect.objectContaining({ is_latest: true }) }, { instance: 'kb-demo-web', filters: {} }]);
    expect(text).toContain(`1. Limits and plans › 2. Limits\n   id ${page} · document ${page} · score 0.800 · v4.2.0 · final\n   confluence_page_id 4242 · confluence_version 7 · url https://s.example/wiki/spaces/D/pages/4242\n   ### 2. Limits The limit is 12 items.`);
    expect(text).toContain('Confluence is the source of truth');
  });
  it('a search inside one page keeps only that page', async () => {
    const { env: e, seen } = env(cfMeta);
    const hit = (await call(e, 'search_knowledge', { q: 'limit', file_path: page })).result.content[0].text as string;
    expect(seen).toEqual([{ instance: 'kb-demo-web', filters: {} }]);
    expect(hit.startsWith('1 results')).toBe(true);
    const miss = (await call(env(cfMeta).env, 'search_knowledge', { q: 'limit', file_path: page + 'other/' })).result.content[0].text as string;
    expect(miss.startsWith('0 results')).toBe(true);
  });
  it('a page without the Confluence tags has no Confluence line', async () => {
    const text = (await call(env({ version: '4.2.0', status: 'draft' }).env, 'search_knowledge', { q: 'limit', scope: 'demo' })).result.content[0].text as string;
    expect(text).not.toContain('onfluence');
  });
  it('get_section and get_document return the page with a head and the Confluence reference', async () => {
    const { env: e } = env(cfMeta);
    const s = (await call(e, 'get_section', { id: page })).result.content[0].text as string;
    expect(s.startsWith(`# Limits and plans\n\n> Source: ${page} · v4.2.0 · final\n\n### 2. Limits`)).toBe(true);
    expect(s).toContain('\n---\nconfluence_page_id 4242 · confluence_version 7 · url ');
    expect((await call(e, 'get_document', { file_path: page })).result.content[0].text).toBe(s);
    expect((await call(e, 'get_section', { id: 'https://other.example.com/x/' })).result.isError).toBe(true);
  });
  it('list_documents with the project scope lists the pages', async () => {
    const text = (await call(env(cfMeta).env, 'list_documents', { scope: 'demo' })).result.content[0].text as string;
    expect(text).toContain(`"file_path": "${page}"`);
  });
});

describe('a large instance (kb-mobile passed 2,500 items)', () => {
  function big(n: number) {
    const keys = Array.from({ length: n }, (_, i) => `prj/big/src/doc-${String(i).padStart(4, '0')}.md`).concat(['co/x/guide/01-a.md', 'co/x/guide/02-b.md', 'co/x/guideline.md']);
    const lists: (string | undefined)[] = [];
    const AI_SEARCH = { get: () => ({
      async search() { return { chunks: [] }; },
      items: {
        async list(o: { page?: number; per_page?: number; search?: string } = {}) {
          lists.push(o.search);
          const hit = keys.filter((k) => !o.search || k.includes(o.search));
          const page = o.page ?? 1, pp = o.per_page ?? 50;
          return { result: hit.slice((page - 1) * pp, page * pp).map((key) => ({ id: key, key })), result_info: { total_count: hit.length } };
        },
        get: (id: string) => ({ download: async () => ({ body: new Response(`text of ${id}`).body! }) }),
      },
    }) };
    return { env: { AI_SEARCH, INSTANCE: `kb-big-${n}` } as unknown as Env, lists };
  }
  it('get_section asks for the one key', async () => {
    const { env, lists } = big(3000);
    const r = await call(env, 'get_section', { id: 'prj/big/src/doc-2999.md' });
    expect(r.result.content[0].text).toBe('text of prj/big/src/doc-2999.md');
    expect(lists.length).toBeLessThanOrEqual(3);
    expect(lists.every((s) => s && s.startsWith('prj/big/src/doc-2999'))).toBe(true);
  });
  it('get_document asks for the document and keeps a sibling out', async () => {
    const { env, lists } = big(3001);
    const text = (await call(env, 'get_document', { file_path: 'co/x/guide.md' })).result.content[0].text as string;
    expect(text.startsWith('co/x/guide.md: 2 part(s)')).toBe(true);
    expect(text).not.toContain('guideline');
    expect(lists.length).toBeLessThanOrEqual(3);
  });
  it('list_documents stops at its budget and says the list is incomplete', async () => {
    const { env, lists } = big(3002);
    const text = (await call(env, 'list_documents', {})).result.content[0].text as string;
    expect(lists.length).toBe(40);
    expect(text).toContain('Incomplete list (kb-big-3002: 2000 of 3005 items read)');
    const scoped = (await call(big(3003).env, 'list_documents', { scope: 'co/x/' })).result.content[0].text as string;
    expect(scoped.startsWith('2 documents under co/x/.')).toBe(true);
    expect(scoped).not.toContain('Incomplete');
  });
});

describe('an item whose indexed copy is old, and a used-up search allowance', () => {
  // Own instance names: the stale list of an instance is kept five minutes in the module.
  const SITE = 'https://docs.example.org/';
  const oldPage = `${SITE}docs/app/plans/`, okPage = `${SITE}docs/app/intro/`;
  const WHY = 'page_limit_reached: ingestion token quota exceeded';
  function env(opts: { quota?: boolean; ignoreStatus?: boolean } = {}) {
    const lists: { instance: string; status?: string }[] = [];
    const web = [
      { id: 'w1', key: oldPage, status: 'outdated', error: WHY, metadata: { version: '1.0.0' } },
      { id: 'w2', key: okPage, status: 'completed', metadata: { version: '1.0.0' } },
    ];
    const up = [
      { id: 'u1', key: 'prj/demo2/src/guide/01-intro.md', status: 'completed', metadata: {} },
      { id: 'u2', key: 'prj/demo2/src/guide/02-steps.md', status: 'error', error: 'embedding failed', metadata: {} },
    ];
    const AI_SEARCH = { get: (name: string) => ({
      async search() {
        if (opts.quota) throw new Error('monthly_query_quota_exceeded');
        const src = name === 'kb-old-web' ? web : up;
        return { chunks: src.map((it, i) => ({ id: it.id, score: 0.9 - i / 10, text: '### Heading\n\nbody', item: { key: it.key, metadata: it.metadata } })) };
      },
      items: {
        async list(o: { status?: string; search?: string } = {}) {
          lists.push({ instance: name, status: o.status });
          const src = name === 'kb-old-web' ? web : up;
          return { result: src.filter((it) => (opts.ignoreStatus || !o.status || it.status === o.status) && (!o.search || it.key.includes(o.search))) };
        },
        get: (id: string) => ({ download: async () => ({ body: new Response(`<article><h1>T</h1><p>text of ${id}</p></article>`).body! }) }),
      },
    }) };
    return { env: { AI_SEARCH, INSTANCE: 'kb-old', WEB: `demo2=kb-old-web=${SITE}` } as unknown as Env, lists };
  }
  const text = async (e: Env, name: string, args: Record<string, unknown>) => { const r = await call(e, name, args); return { text: r.result.content[0].text as string, isError: r.result.isError as boolean }; };

  it('words the warning by status, and gives a page its own address as the place to read', () => {
    expect(staleNote(okPage, 'completed')).toBe('');
    expect(staleNote(okPage, undefined)).toBe('');
    expect(staleNote(oldPage, 'outdated', WHY)).toContain(`OUT OF DATE`);
    expect(staleNote(oldPage, 'outdated', WHY)).toContain(`Read the current page at ${oldPage}`);
    expect(staleNote(oldPage, 'outdated', WHY)).toContain(WHY);
    expect(staleNote('co/a/01-x.md', 'error')).toContain('NOT INDEXED PROPERLY (no reason given)');
    expect(staleNote('co/a/01-x.md', 'error')).toContain('Ask the knowledge admin');
  });
  it('get_section and get_document open an old page with the warning; a current page has none', async () => {
    const { env: e } = env();
    const old = await text(e, 'get_section', { id: oldPage });
    expect(old.text).toContain('> OUT OF DATE');
    expect(old.text).toContain(WHY);
    expect(old.text.indexOf('OUT OF DATE')).toBeLessThan(old.text.indexOf('text of w1'));
    expect((await text(e, 'get_document', { file_path: oldPage })).text).toContain('> OUT OF DATE');
    expect((await text(e, 'get_section', { id: okPage })).text).not.toMatch(/OUT OF DATE|NOT INDEXED/);
  });
  it('get_document says which parts of an uploaded document failed to index', async () => {
    const { env: e } = env();
    const d = (await text(e, 'get_document', { file_path: 'prj/demo2/src/guide.md' })).text;
    expect(d).toContain('> 1 of 2 part(s): NOT INDEXED PROPERLY (embedding failed)');
    expect(d).toContain('Parts: prj/demo2/src/guide/02-steps.md');
    expect((await text(e, 'get_section', { id: 'prj/demo2/src/guide/02-steps.md' })).text.startsWith('> NOT INDEXED PROPERLY')).toBe(true);
    expect((await text(e, 'get_section', { id: 'prj/demo2/src/guide/01-intro.md' })).text).not.toContain('NOT INDEXED');
  });
  it('list_documents marks the rows and names the old documents above the list', async () => {
    const { env: e } = env();
    const t = (await text(e, 'list_documents', { scope: 'demo2' })).text;
    expect(t).toContain('2 document(s) are OUT OF DATE in the index');
    const rows = JSON.parse(t.slice(t.indexOf('[')));
    expect(rows.find((r: any) => r.file_path === oldPage)).toMatchObject({ index: 'outdated', index_error: WHY });
    expect(rows.find((r: any) => r.file_path === 'prj/demo2/src/guide.md')).toMatchObject({ index: 'error' });
    expect(rows.find((r: any) => r.file_path === okPage)).not.toHaveProperty('index');
  });
  it('a search result from an old item carries the warning; asking twice lists the stale items once', async () => {
    const { env: e, lists } = env({ ignoreStatus: true });   // a binding that ignores the status filter must not mark every item
    const t = (await text(e, 'search_knowledge', { q: 'plans', scope: 'demo2' })).text;
    const blocks = t.split('\n\n');
    expect(blocks.find((b) => b.includes(`id ${oldPage}`))).toContain('OUT OF DATE');
    expect(blocks.find((b) => b.includes(`id ${okPage}`))).not.toContain('OUT OF DATE');
    expect(blocks.find((b) => b.includes('02-steps.md'))).toContain('NOT INDEXED PROPERLY');
    const n = lists.filter((l) => l.status).length;
    expect(n).toBe(4);   // two instances, two statuses
    await text(e, 'search_knowledge', { q: 'plans again', scope: 'demo2' });
    expect(lists.filter((l) => l.status).length).toBe(n);
  });
  it('a used-up search allowance says so, points at the tools that still work, and is an error', async () => {
    expect(isQuotaError(new Error('monthly_query_quota_exceeded'))).toBe(true);
    expect(isQuotaError('AiSearchError: 7069 monthly_query_quota_exceeded')).toBe(true);
    expect(isQuotaError(new Error('instance x not found'))).toBe(false);
    const { env: e } = env({ quota: true });
    const r = await text(e, 'search_knowledge', { q: 'plans', scope: 'demo2' });
    expect(r.isError).toBe(true);
    expect(r.text).toBe(QUOTA_MESSAGE);
    expect(r.text).toMatch(/list_documents.*get_document/s);
    expect(r.text).toContain('not a sign-in problem');
    // Reading does not use the search allowance.
    expect((await text(e, 'get_section', { id: okPage })).isError).toBe(false);
    expect((await text(e, 'list_documents', { scope: 'demo2' })).isError).toBe(false);
  });
});
