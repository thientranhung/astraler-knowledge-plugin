// KB API v3 (docs/proposals/kb-api-v3.md): one instance = one project. Doors, push, search, recent_changes, questions, read keys.
import { describe, it, expect, beforeAll } from 'vitest';
import { makeEnv } from './harness';
import { api, admin, issue, mcp, mcpHttp, push, pushAll, ADMIN, LUMO, PRD } from './fixtures';
import { consentPage, whoFromProps } from '../src/index';
import type { Env } from '../src/index';

let env: Env; let DB: D1Database; let writeTok: string; let readTok: string;

beforeAll(async () => {
  ({ env, DB } = await makeEnv());
  writeTok = await issue(env, 'lumo-pm', 'write');
  readTok = await issue(env, 'lumo-dev-team', 'read');
});

describe('doors: each key opens only its own door', () => {
  it('admin key: /admin only; it cannot push', async () => {
    expect((await admin(env, 'GET', '/admin/tokens')).status).toBe(200);
    for (const [m, p] of [['GET', '/docs'], ['POST', '/ingest-doc'], ['POST', '/delete-doc'], ['GET', '/questions'], ['POST', '/questions/1']] as const)
      expect((await admin(env, m, p, {})).status).toBe(401);
  });
  it('write token: push routes only; not /admin, not /mcp', async () => {
    expect((await api(env, 'GET', '/docs', { key: writeTok })).status).toBe(200);
    expect((await api(env, 'GET', '/questions', { key: writeTok })).status).toBe(200);
    for (const [m, p] of [['GET', '/admin/tokens'], ['POST', '/admin/tokens'], ['GET', '/admin/stats']] as const) expect((await api(env, m, p, { key: writeTok, body: {} })).status).toBe(401);
    const r = await mcpHttp(env, writeTok, { jsonrpc: '2.0', id: 1, method: 'tools/list' }).catch(() => ({ status: 401 }));
    expect(r.status).not.toBe(200);                               // a write token is not a reader
  });
  it('read key: reads through /mcp; it cannot push, close questions or administer', async () => {
    for (const [m, p] of [['GET', '/docs'], ['POST', '/ingest-doc'], ['POST', '/delete-doc'], ['GET', '/questions'], ['POST', '/questions/1'], ['GET', '/admin/tokens']] as const)
      expect((await api(env, m, p, { key: readTok, body: {} })).status).toBe(401);
    const r = await mcpHttp(env, readTok, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(r.status).toBe(200);
    expect(r.json.result.tools.map((t: any) => t.name)).toEqual(['search_knowledge', 'get_section', 'get_document', 'list_documents', 'ask_pm', 'recent_changes']);
  });
  it('no key, a wrong key and a revoked key are refused', async () => {
    expect((await api(env, 'GET', '/docs')).status).toBe(401);
    expect((await api(env, 'GET', '/docs', { key: 'kbw_nope' })).status).toBe(401);
    const t = await issue(env, 'temp', 'write');
    expect((await api(env, 'GET', '/docs', { key: t })).status).toBe(200);
    expect((await admin(env, 'POST', '/admin/tokens/revoke', { label: 'temp' })).json.revoked).toBe(1);
    expect((await api(env, 'GET', '/docs', { key: t })).status).toBe(401);
    expect(JSON.stringify((await admin(env, 'GET', '/admin/tokens')).json)).not.toMatch(/kb[rw]_[0-9a-f]{20}/);   // listing shows metadata, never a token
    expect((await DB.prepare('SELECT token_hash FROM tokens LIMIT 1').first<{ token_hash: string }>())!.token_hash).toMatch(/^[0-9a-f]{64}$/);
  });
  it('a read key revoked mid-session stops an OAuth session at once', async () => {
    const t = await issue(env, 'ephemeral', 'read');
    const hash = (await DB.prepare("SELECT token_hash FROM tokens WHERE label='ephemeral'").first<{ token_hash: string }>())!.token_hash;
    const call = async () => (await import('../src/index')).mcpRequest(env, new Request('https://x/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) }), whoFromProps({ label: 'ephemeral', tokenHash: hash })!);
    expect((await call()).status).toBe(200);
    await admin(env, 'POST', '/admin/tokens/revoke', { label: 'ephemeral', role: 'read' });
    expect((await call()).status).toBe(401);
    expect((await mcpHttp(env, t, { jsonrpc: '2.0', id: 1, method: 'ping' }).catch(() => ({ status: 401 }))).status).not.toBe(200);
  });
  it('an instance that is not KB_KIND=project serves no push routes and only the four shared tools', async () => {
    const other = await makeEnv({ KB_KIND: undefined });
    const tok = await issue(other.env, 'x', 'write');
    expect((await api(other.env, 'GET', '/docs', { key: tok })).status).toBe(404);
    const rd = await issue(other.env, 'r', 'read');
    const r = await mcpHttp(other.env, rd, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(r.json.result.tools.map((t: any) => t.name)).toEqual(['search_knowledge', 'get_section', 'get_document', 'list_documents']);
    expect((await mcp(other.env, 'r', 'ask_pm', { question: 'x' }).catch((e) => ({ isError: true, json: String(e) }))).isError).toBe(true);
  });
});

describe('push (write token)', () => {
  it('Lumo scenario 1: push everything, push again and nothing is sent', async () => {
    await pushAll(env, writeTok);
    const docs = (await api(env, 'GET', '/docs', { key: writeTok })).json;
    expect(docs).toHaveLength(LUMO.length);
    expect(docs).toContainEqual({ path: 'docs/v1/prd-tong.md', file_hash: 'a1a1a1a1a1a1', kind: 'source', maturity: 'final', read: 1 });   // hash stored verbatim; read only on sources
    expect(docs).toContainEqual({ path: 'knowledge/cards/trial.md', file_hash: 'b2b2b2b2b2b2', kind: 'card', maturity: 'final' });
    for (const d of LUMO) expect((await push(env, writeTok, d)).json).toMatchObject({ status: 'skipped', embedded: 0 });
  });
  it('rejects bad paths, kinds, maturities and a missing hash', async () => {
    const ok = { content: '# T\n\n## a\n\nb', kind: 'card', maturity: 'final', file_hash: 'h' };
    for (const path of ['../x.md', 'a/../../x.md', '/abs.md', 'a//b.md', 'x.txt', 'img/paywall.png', '', 'a\\b.md']) expect((await api(env, 'POST', '/ingest-doc', { key: writeTok, body: { ...ok, path } })).status).toBe(400);
    for (const patch of [{ kind: 'nope' }, { kind: undefined }, { maturity: 'nope' }, { file_hash: '' }, { file_hash: undefined }]) expect((await api(env, 'POST', '/ingest-doc', { key: writeTok, body: { ...ok, path: 'knowledge/x.md', ...patch } })).status).toBe(400);
  });
  it('strips frontmatter (the H1 becomes the title) and indexes a title-only note', async () => {
    expect((await DB.prepare("SELECT title FROM docs WHERE file_path='docs/v1/prd-tong.md'").first<{ title: string }>())!.title).toBe('PRD tổng Lumo');
    const r = await push(env, writeTok, { path: 'docs/n.md', kind: 'source', maturity: 'draft', hash: 'n', content: '---\nk: v\n---\n# Chỉ có tiêu đề\n' });
    expect(r.json).toMatchObject({ status: 'ok', title: 'Chỉ có tiêu đề', sections: 1 });
    expect((await api(env, 'POST', '/delete-doc', { key: writeTok, body: { path: 'docs/n.md' } })).json.deleted).toBe(1);
  });
});

describe('Lumo scenario 2: search', () => {
  it('"dùng thử mấy ngày?" finds both 7 and 3 days, with the open conflict as a warning', async () => {
    const r = await mcp(env, 'lumo-dev-team', 'search_knowledge', { q: 'dùng thử mấy ngày?' });
    expect(r.isError).toBe(false);
    const all = JSON.stringify(r.json.results);
    expect(all).toContain('7 ngày'); expect(all).toContain('3 ngày');
    for (const x of r.json.results) {
      expect(['card', 'ledger', 'source', 'warning', 'changelog']).toContain(x.kind);
      expect(['draft', 'review', 'final', 'superseded', 'unknown']).toContain(x.maturity);
      expect(x.source).toMatchObject({ path: expect.stringMatching(/\.md$/), heading_path: expect.any(String), section_id: expect.stringMatching(/^[0-9a-f]{32}$/) });
    }
    expect(r.json.results.find((x: any) => x.kind === 'source')).toMatchObject({ read: true });
    expect(r.json.warnings.length).toBeGreaterThan(0);
    expect(JSON.stringify(r.json.warnings)).toContain('Mâu thuẫn');
  });
  it('get_section, get_document, list_documents, file_path narrowing', async () => {
    const hit = (await mcp(env, 'x', 'search_knowledge', { q: 'Coin quà tặng', mode: 'keyword' })).json.results[0];
    const s = await mcp(env, 'x', 'get_section', { id: hit.source.section_id });
    expect(s.json).toMatchObject({ path: hit.source.path, body: expect.stringContaining('Coin') });
    expect((await mcp(env, 'x', 'get_section', { id: 'f'.repeat(32) })).text).toBe('not found');
    expect((await mcp(env, 'x', 'get_document', { file_path: 'knowledge/cards/trial.md' })).text).toContain('7 ngày');
    expect(((await mcp(env, 'x', 'list_documents')).json as any[]).map((d) => d.path)).toContain('knowledge/ledgers/taxonomy.md');
    const narrowed = await mcp(env, 'x', 'search_knowledge', { q: 'dùng thử ngày', file_path: 'knowledge/cards/trial.md', mode: 'keyword' });
    expect(narrowed.json.results.length).toBeGreaterThan(0);
    expect(narrowed.json.results.every((x: any) => x.source.path === 'knowledge/cards/trial.md')).toBe(true);
  });
  it('tool descriptions carry KB_DESCRIPTION so a model with two KBs can choose', async () => {
    const r = await mcpHttp(env, readTok, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    expect(r.json.result.tools[0].description).toContain('Second brain of the Lumo app');
  });
});

describe('Lumo scenario 3: recent_changes', () => {
  it('after editing §2 of prd-tong and adding a changelog entry, it returns exactly that section and the entry', async () => {
    const before = new Date(Date.now() - 1000).toISOString();
    const cl = LUMO.find((d) => d.kind === 'changelog')!;
    await DB.prepare("UPDATE changes SET at = datetime('now','-30 days')").run();     // everything pushed so far is old news
    expect((await push(env, writeTok, { ...LUMO[0], content: PRD('3'), hash: 'a9a9a9a9a9a9' })).json).toMatchObject({ status: 'ok', embedded: 1 });   // only §2 re-embedded
    expect((await push(env, writeTok, { ...cl, content: cl.content + '\n## 1.1.0 · 2026-11-12\n\nĐổi dùng thử từ 7 xuống 3 ngày (PRD §2).\n', hash: 'e6e6e6e6e6e6' })).json.status).toBe('ok');
    const r = await mcp(env, 'x', 'recent_changes', { since: before });
    expect(r.isError).toBe(false);
    expect(r.json.changes).toHaveLength(1);
    expect(r.json.changes[0]).toMatchObject({ path: 'docs/v1/prd-tong.md', heading_path: '2. Dùng thử', change: 'changed', kind: 'source', maturity: 'final', at: expect.any(String) });
    expect(r.json.changelog.map((e: any) => e.version)).toContain('1.1.0');
    expect(JSON.stringify(r.json.changelog)).toContain('3 ngày');
  });
  it('added, removed, newest first, since and limit', async () => {
    await DB.prepare("UPDATE changes SET at = datetime('now','-30 days')").run();
    await push(env, writeTok, { path: 'knowledge/cards/new.md', kind: 'card', maturity: 'draft', hash: 'n1', content: '# Mới\n\n## A\n\nmột\n\n## B\n\nhai\n' });
    await push(env, writeTok, { path: 'knowledge/cards/new.md', kind: 'card', maturity: 'draft', hash: 'n2', content: '# Mới\n\n## A\n\nmột\n\n## C\n\nba\n' });   // B removed, C added
    await api(env, 'POST', '/delete-doc', { key: writeTok, body: { path: 'knowledge/cards/new.md' } });
    const r = (await mcp(env, 'x', 'recent_changes', { since: '2020-01-01', limit: 200 })).json;
    const mine = r.changes.filter((c: any) => c.path === 'knowledge/cards/new.md').map((c: any) => `${c.heading_path}:${c.change}`);
    expect(mine).toEqual(expect.arrayContaining(['A:added', 'B:added', 'B:removed', 'C:added', 'A:removed', 'C:removed']));
    expect(r.changes.some((c: any) => c.kind === 'changelog')).toBe(false);           // the changelog is reported on its own
    const ids = (await DB.prepare('SELECT id FROM changes ORDER BY id DESC').all<{ id: number }>()).results.map((x) => x.id);
    expect(ids).toEqual([...ids].sort((a, b) => b - a));
    expect((await mcp(env, 'x', 'recent_changes', { since: '2020-01-01', limit: 2 })).json.changes).toHaveLength(2);
    expect((await mcp(env, 'x', 'recent_changes', { since: '2999-01-01' })).json.changes).toHaveLength(0);
    expect((await mcp(env, 'x', 'recent_changes', { since: 'not a date' })).isError).toBe(true);
    expect((await mcp(env, 'x', 'recent_changes')).json.since).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);   // default: 14 days back
  });
  it('a heading inserted in the middle of a document is ONE added, not a shift of everything below it', async () => {
    await DB.prepare("UPDATE changes SET at = datetime('now','-30 days')").run();
    const base = { path: 'knowledge/ledgers/tax2.md', kind: 'ledger', maturity: 'draft', hash: 't1', content: '# Tax\n\n## Events\n\nview_paywall\n\n## Properties\n\nplan_id\n\n## Users\n\nuser_id\n' };
    await push(env, writeTok, base);
    await DB.prepare("UPDATE changes SET at = datetime('now','-30 days')").run();
    // a new group goes ABOVE the existing ones: Properties and Users move from ord 1,2 to 2,3
    expect((await push(env, writeTok, { ...base, hash: 't2', content: '# Tax\n\n## Screens\n\nhome\n\n## Events\n\nview_paywall\n\n## Properties\n\nplan_id\n\n## Users\n\nuser_id\n' })).json.status).toBe('ok');
    let r = (await mcp(env, 'x', 'recent_changes', { since: new Date(Date.now() - 60_000).toISOString() })).json.changes;
    expect(r.map((c: any) => `${c.heading_path}:${c.change}`)).toEqual(['Screens:added']);
    // and removing one from the middle is ONE removed
    await DB.prepare("UPDATE changes SET at = datetime('now','-30 days')").run();
    await push(env, writeTok, { ...base, hash: 't3', content: '# Tax\n\n## Screens\n\nhome\n\n## Properties\n\nplan_id\n\n## Users\n\nuser_id\n' });
    r = (await mcp(env, 'x', 'recent_changes', { since: new Date(Date.now() - 60_000).toISOString() })).json.changes;
    expect(r.map((c: any) => `${c.heading_path}:${c.change}`)).toEqual(['Events:removed']);
    // searching still finds every section under its new ids
    const hit = (await mcp(env, 'x', 'search_knowledge', { q: 'plan_id', mode: 'keyword' })).json.results.find((x: any) => x.source.path === 'knowledge/ledgers/tax2.md');
    expect(hit.source.heading_path).toBe('Properties');
    expect((await mcp(env, 'x', 'get_section', { id: hit.source.section_id })).json.body).toContain('plan_id');
  });
  it('a metadata-only change (draft -> final) is one logged change of the document, with no re-embedding', async () => {
    const t = LUMO[3];
    await DB.prepare("UPDATE changes SET at = datetime('now','-30 days')").run();
    expect((await push(env, writeTok, { ...t, maturity: 'final' })).json).toMatchObject({ status: 'skipped', metadata_updated: true });
    const r = (await mcp(env, 'x', 'recent_changes', { since: new Date(Date.now() - 5000).toISOString() })).json.changes;
    expect(r).toEqual([expect.objectContaining({ path: t.path, heading_path: '', change: 'changed', maturity: 'final' })]);
  });
});

describe('Lumo scenario 4: questions', () => {
  it('ask_pm by a reader shows in GET /questions with the key label as asked_by; the PM closes it', async () => {
    const asked = await mcp(env, 'lumo-dev-team', 'ask_pm', { question: 'Dùng thử 7 hay 3 ngày?', context: 'đang viết story paywall' });
    expect(asked.json).toMatchObject({ id: expect.any(Number), status: 'open' });
    const open = (await api(env, 'GET', '/questions?status=open', { key: writeTok })).json;
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ asked_by: 'lumo-dev-team', channel: 'mcp', status: 'open', question: 'Dùng thử 7 hay 3 ngày?', context: 'đang viết story paywall' });
    expect((await api(env, 'POST', `/questions/${asked.json.id}`, { key: writeTok, body: { status: 'answered' } })).status).toBe(400);
    expect((await api(env, 'POST', `/questions/${asked.json.id}`, { key: writeTok, body: { status: 'answered', answer_ref: 'A-0007' } })).status).toBe(200);
    expect((await api(env, 'GET', '/questions?status=open', { key: writeTok })).json).toHaveLength(0);
    expect((await api(env, 'GET', '/questions?status=answered', { key: writeTok })).json[0]).toMatchObject({ answer_ref: 'A-0007' });
    expect((await api(env, 'POST', '/questions/9999', { key: writeTok, body: { status: 'dropped' } })).status).toBe(404);
    expect((await mcp(env, 'x', 'ask_pm', { question: '  ' })).isError).toBe(true);
  });
  it('through the fixed-header /mcp the asker is the label of the read key', async () => {
    const r = await mcpHttp(env, readTok, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ask_pm', arguments: { question: 'Qua header?' } } });
    expect(r.status).toBe(200);
    expect((await api(env, 'GET', '/questions?status=open', { key: writeTok })).json.at(-1)).toMatchObject({ asked_by: 'lumo-dev-team', question: 'Qua header?' });
  });
});

describe('sign-in page', () => {
  it('asks for the project read key and names the KB', () => {
    const d = { clientName: 'Claude', clientDomain: null, redirectHost: 'claude.ai', redirectIsLoopback: false, scope: ['mcp:read'] } as any;
    const html = consentPage(d, 'h1', 'Lumo');
    expect(html).toContain('Lumo'); expect(html).toContain('name="passphrase"'); expect(html).toContain('value="approve"');
    expect(consentPage(d, 'h1', 'Lumo', 'Khoá không đúng')).toContain('Khoá không đúng');
  });
});
