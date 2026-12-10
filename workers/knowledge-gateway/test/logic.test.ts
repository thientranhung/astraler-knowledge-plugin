import { describe, expect, it } from 'vitest';
import { parseConfluence, confluenceLine, buildFilters, clampK, searchOptions, diversify, docOf, folderRange, parseHeader, partsOf, scopePrefix, snippet, type Chunk } from '../src/logic';

describe('keys and documents', () => {
  it('maps parts to their document and single files to themselves', () => {
    expect(docOf('co/pm/growth/lifecycle-marketing/14-7-a-b-testing.md')).toBe('co/pm/growth/lifecycle-marketing.md');
    expect(docOf('co/pm/std/bet-quality-bar.md')).toBe('co/pm/std/bet-quality-bar.md');
    expect(docOf('_map.md')).toBe('_map.md');
    expect(docOf('co/pm/analytics/events-properties-template.xlsx')).toBe('co/pm/analytics/events-properties-template.xlsx');
  });
  it('lists the parts of a document in order, and nothing from a sibling', () => {
    const keys = ['co/pm/x/b/02-two.md', 'co/pm/x/b/01-one.md', 'co/pm/x/bb/01-other.md', 'co/pm/x/b.md.bak', 'co/pm/x/b/sub/01-deep.md'];
    expect(partsOf('co/pm/x/b.md', keys)).toEqual(['co/pm/x/b/01-one.md', 'co/pm/x/b/02-two.md']);
    expect(partsOf('co/pm/x/b/02-two.md', keys)).toEqual(['co/pm/x/b/02-two.md']);
    expect(partsOf('_map.md', ['_map.md'])).toEqual(['_map.md']);
    expect(partsOf('a/x.md', ['a/x/100-c.md', 'a/x/02-b.md', 'a/x/11-a.md'])).toEqual(['a/x/02-b.md', 'a/x/11-a.md', 'a/x/100-c.md']);
    expect(docOf('a/x/100-c.md')).toBe('a/x.md');
  });
});

describe('scope and filters', () => {
  it('normalises scope', () => {
    expect(scopePrefix('company')).toBe('co/');
    expect(scopePrefix('spark')).toBe('prj/spark/');
    expect(scopePrefix('project:lumo')).toBe('prj/lumo/');
    expect(scopePrefix('co/pm/growth')).toBe('co/pm/growth/');
    expect(scopePrefix('')).toBeUndefined();
    expect(scopePrefix('../etc')).toBeUndefined();
  });
  it('builds a folder range and keeps latest versions by default', () => {
    expect(folderRange('prj/spark/')).toEqual({ $gte: 'prj/spark/', $lt: 'prj/spark0' });
    expect(buildFilters({ q: 'x', scope: 'spark' })).toEqual({ is_latest: true, folder: { $gte: 'prj/spark/', $lt: 'prj/spark0' } });
    expect(buildFilters({ q: 'x', include_old_versions: true })).toEqual({});
    expect(buildFilters({ q: 'x', scope: 'spark', file_path: 'co/pm/growth/lifecycle-marketing/03-a.md' }).folder)
      .toEqual({ $gte: 'co/pm/growth/lifecycle-marketing/', $lt: 'co/pm/growth/lifecycle-marketing0' });
  });
});

describe('results', () => {
  const c = (key: string, score: number): Chunk => ({ id: key, score, text: '', item: { key } });
  it('keeps at most two chunks per document', () => {
    const r = diversify([c('a/x/01-a.md', .9), c('a/x/02-b.md', .8), c('a/x/03-c.md', .7), c('a/y.md', .6), c('a/x/04-d.md', .5)], 8);
    expect(r.map((x) => x.item.key)).toEqual(['a/x/01-a.md', 'a/x/02-b.md', 'a/y.md']);
  });
  it('reads the header block', () => {
    const t = '# Bets and Roadmapping v2 — Bet selection process\n\n> **Chuẩn CPO · Công ty · v2 · final · 2026-09-17 · phần 3/8**\n> Tóm tắt: x\n\nICE = Impact × Confidence / Effort.';
    expect(parseHeader(t)).toEqual({ title: 'Bets and Roadmapping v2', section: 'Bet selection process', label: 'Chuẩn CPO · Công ty · v2 · final · 2026-09-17 · phần 3/8' });
    expect(snippet(t)).toBe('ICE = Impact × Confidence / Effort.');
    expect(parseHeader('# Bet Quality Bar — Review Rubric — Blocking checks\n').title).toBe('Bet Quality Bar — Review Rubric');
  });
  it('clamps k', () => {
    expect(clampK(undefined)).toBe(8);
    expect(clampK(100)).toBe(30);
    expect(clampK('3')).toBe(3);
  });
});

describe('searchOptions', () => {
  it('states its own thresholds so the instance cannot empty a search', () => {
    const o = searchOptions({ q: 'what is MP', scope: 'inception' }, 8) as any;
    expect(o.reranking).toEqual({ match_threshold: 0 });
    expect(o.retrieval).toMatchObject({ match_threshold: 0.3, keyword_match_mode: 'or', max_num_results: 24 });
    expect(o.retrieval.retrieval_type).toBeUndefined();
  });
  it('maps mode to retrieval_type', () => {
    expect((searchOptions({ mode: 'semantic' }, 8) as any).retrieval.retrieval_type).toBe('vector');
    expect((searchOptions({ mode: 'keyword' }, 20) as any).retrieval).toMatchObject({ retrieval_type: 'keyword', max_num_results: 50 });
  });
});

describe('Confluence reference in the head block', () => {
  const head = '# Example Guide — Scope\n\n> **Confluence page · Project Demo · v7 · final · 2026-03-04 · part 2/3**\n> Source: Confluence · Owner: An';
  it('reads page id, indexed version and url', () => {
    const cf = parseConfluence(`${head} · Confluence: page_id=4242 version=7 url=https://s.example/wiki/pages/viewpage.action?pageId=4242\n\n## Scope\ntext`);
    expect(cf).toEqual({ page_id: '4242', version: '7', url: 'https://s.example/wiki/pages/viewpage.action?pageId=4242' });
    expect(confluenceLine(cf!)).toBe('confluence_page_id 4242 · confluence_version 7 · url https://s.example/wiki/pages/viewpage.action?pageId=4242');
  });
  it('works without a url', () => {
    expect(parseConfluence(`${head} · Confluence: page_id=4242 version=7\n\nbody`)).toEqual({ page_id: '4242', version: '7', url: '' });
  });
  it('is null for a part that is not from Confluence, even when its text mentions the pattern', () => {
    expect(parseConfluence(`${head}\n\n## Scope\ntext`)).toBeNull();
    expect(parseConfluence('# T\n\n> Source: repo · Owner: \n\nSee Confluence: page_id=1 version=2 in the body')).toBeNull();
  });
});
