import { describe, expect, it } from 'vitest';
import { allInstances, instanceOfKey, instanceScope, mergeChunks, parseRoutes, targets, type Chunk } from '../src/logic';
import { mcpHandle, type Env } from '../src/mcp';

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
