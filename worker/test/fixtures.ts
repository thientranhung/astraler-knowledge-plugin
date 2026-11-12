import worker, { app, mcpHandle, whoFromProps } from '../src/index';
import type { Env } from '../src/index';

export const ADMIN = 'admin-key';
export const U = 'https://lumo.kb.test';

export async function api(env: Env, method: string, path: string, opts: { key?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (opts.key) headers.Authorization = `Bearer ${opts.key}`;
  const r = await app.fetch(new Request(U + path, { method, headers, body: opts.body === undefined || method === 'GET' ? undefined : JSON.stringify(opts.body) }), env);
  const text = await r.text();
  let json: any; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json };
}
export const admin = (env: Env, method: string, path: string, body?: unknown) => api(env, method, path, { key: ADMIN, body });
export const issue = async (env: Env, label: string, role: 'read' | 'write'): Promise<string> => (await admin(env, 'POST', '/admin/tokens', { label, role })).json.token;

/** MCP call as a signed-in reader (the way an OAuth session reaches the tools). */
export async function mcp(env: Env, label: string, tool: string, args: Record<string, unknown> = {}, tokenHash: string | null = null) {
  const r: any = await mcpHandle(env, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }, whoFromProps({ label, tokenHash })!);
  const text: string = r.result.content[0].text;
  let json: any; try { json = JSON.parse(text); } catch { json = text; }
  return { isError: r.result.isError as boolean, json, text };
}
/** MCP over HTTP with a fixed Bearer header, through the real default export (what Figma-style clients do). */
export async function mcpHttp(env: Env, key: string, rpc: object) {
  const r = await worker.fetch(new Request(U + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(rpc) }), env, {} as ExecutionContext);
  return { status: r.status, json: r.status === 202 ? null : await r.json() as any };
}

export type Doc = { path: string; kind: string; maturity: string; read?: boolean; hash: string; content: string };
export const PRD = (days: string) => `---\ntitle: PRD tổng Lumo\n---\n# PRD tổng Lumo\n\n## 1. Mục tiêu\n\nLumo là app ghi chú giọng nói.\n\n## 2. Dùng thử\n\nLumo cho dùng thử ${days} ngày, sau đó trả phí.\n\n## 3. Coin\n\nCoin đổi được quà tặng.\n`;
export const LUMO: Doc[] = [
  { path: 'docs/v1/prd-tong.md', kind: 'source', maturity: 'final', read: true, hash: 'a1a1a1a1a1a1', content: PRD('7') },
  { path: 'knowledge/cards/trial.md', kind: 'card', maturity: 'final', hash: 'b2b2b2b2b2b2', content: '# Trial Lumo\n\n## Dùng thử\n\nQuyết định tháng 10: dùng thử 7 ngày.\n' },
  { path: 'knowledge/issues.md', kind: 'warning', maturity: 'review', hash: 'c3c3c3c3c3c3', content: '# Điểm mở\n\n## Mâu thuẫn dùng thử\n\nPRD ghi dùng thử 7 ngày, bản Figma ghi dùng thử 3 ngày. Chưa chốt.\n' },
  { path: 'knowledge/ledgers/taxonomy.md', kind: 'ledger', maturity: 'draft', hash: 'd4d4d4d4d4d4', content: '# Taxonomy Lumo\n\n## Events\n\nview_paywall, start_trial.\n\n## Properties\n\nplan_id, trial_days.\n' },
  { path: 'knowledge/CHANGELOG.md', kind: 'changelog', maturity: 'final', hash: 'e5e5e5e5e5e5', content: '# CHANGELOG\n\n## 1.0.0 · 2026-11-01\n\nBản đầu: PRD, card trial, taxonomy.\n' },
];
export const push = (env: Env, token: string, d: Doc, extra: Record<string, unknown> = {}) =>
  api(env, 'POST', '/ingest-doc', { key: token, body: { path: d.path, content: d.content, kind: d.kind, maturity: d.maturity, read: d.read, file_hash: d.hash, ...extra } });
export async function pushAll(env: Env, token: string, docs = LUMO) {
  for (const d of docs) { const r = await push(env, token, d); if (r.status !== 200) throw new Error(`push ${d.path}: ${JSON.stringify(r.json)}`); }
}
