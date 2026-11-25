// Astraler knowledge gateway: the one MCP endpoint clients use. Cloudflare AI Search (namespace `astraler`)
// does ingest, chunking, embedding and search; this Worker decides scope, keeps one long document from filling
// every result, returns whole documents, and signs clients in. Since 2026-11-25 it serves more than one instance
// (`kb-mobile`, and `kb-inside` for internal Jira and Confluence how-to), chosen per call from the scope and the
// key prefix (ROUTES); there is still one Worker and one MCP endpoint.
// It keeps the tool names of the old PM knowledge base Worker (search_knowledge, get_section, get_document,
// list_documents), so the plugins switch by changing a URL. Design: docs/history/mot-kho-kien-thuc.md. Tools: mcp.ts.
import { OAuthProvider, AuthorizationError, CimdFetchError, type OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import { mcpHandle, rpcErr, safeEqual, type Env, type RpcReq } from './mcp';
export { mcpHandle, type Env } from './mcp';

async function mcpRequest(env: Env, req: Request): Promise<Response> {
  if (req.method !== 'POST') return new Response(null, { status: 405 });
  let body: RpcReq | RpcReq[];
  try { body = await req.json(); } catch { return Response.json(rpcErr(null, -32700, 'parse error'), { status: 400 }); }
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => mcpHandle(env, m)))).filter(Boolean);
    return out.length ? Response.json(out) : new Response(null, { status: 202 });
  }
  const out = await mcpHandle(env, body);
  return out ? Response.json(out) : new Response(null, { status: 202 });
}

// ---------- OAuth: /authorize signs in with the team key (until Cloudflare Access is on) ----------
const esc = (v: string) => v.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

function consentPage(d: Awaited<ReturnType<OAuthHelpers['describeConsent']>>, handle: string, error?: string): string {
  const origin = d.clientDomain ? `Công bố bởi <strong>${esc(d.clientDomain)}</strong>.` : 'Ứng dụng này tự đăng ký, tên chưa được xác minh.';
  return `<!doctype html><html lang="vi"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cấp quyền cho ${esc(d.clientName)}</title>
<style>body{font:16px/1.5 system-ui;max-width:28rem;margin:10vh auto;padding:0 1rem;color:#111}input,button{font:inherit;padding:.6rem .8rem;margin:.3rem 0}input{width:100%;box-sizing:border-box}button{cursor:pointer}.err{color:#b00020}</style>
<h1>Kho kiến thức Astraler</h1>
<p><strong>${esc(d.clientName)}</strong> muốn đọc kho kiến thức Astraler. ${origin} Token sẽ gửi tới <strong>${esc(d.redirectHost)}</strong>.</p>
${d.redirectIsLoopback ? '<p><strong>Quyền sẽ gửi tới một ứng dụng trên máy này.</strong> Chỉ tiếp tục nếu bạn vừa mở đăng nhập từ ứng dụng đó.</p>' : ''}
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post">
  <input type="hidden" name="handle" value="${esc(handle)}">
  <input type="password" name="passphrase" placeholder="Khoá của team" autocomplete="current-password" required autofocus>
  <button name="decision" value="approve">Cho phép</button>
  <button name="decision" value="deny" formnovalidate>Từ chối</button>
</form></html>`;
}

async function authorize(req: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const text = (msg: string, status = 400) => new Response(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  try {
    if (req.method === 'GET') {
      const r = await oauth.parseAuthRequest(req);
      const details = await oauth.describeConsent(r);
      const consent = await oauth.beginConsent(r);
      consent.headers.set('Content-Type', 'text/html; charset=utf-8');
      consent.headers.set('Content-Security-Policy', PAGE_CSP);
      return new Response(consentPage(details, consent.handle), { headers: consent.headers });
    }
    if (req.method !== 'POST') return text('method not allowed', 405);
    const form = await req.formData();
    const handle = String(form.get('handle') ?? '');
    if (form.get('decision') !== 'approve') {
      const denied = await oauth.denyConsent(req, handle);
      return new Response(null, { status: 302, headers: denied.headers });
    }
    const pass = String(form.get('passphrase') ?? '');
    if (!env.API_KEY || !pass || !(await safeEqual(pass, env.API_KEY))) {
      const r = await oauth.parseAuthRequest(req).catch(() => null);
      if (!r) return text('Phiên hết hạn, hãy bắt đầu lại từ ứng dụng.');
      const details = await oauth.describeConsent(r);
      const h = new Headers({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': PAGE_CSP });
      return new Response(consentPage(details, handle, 'Sai khoá.'), { status: 401, headers: h });
    }
    const approved = await oauth.approveConsent(req, handle, { scope: ['mcp:read'] });
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request, userId: 'astraler', metadata: {}, scope: approved.request.scope, props: { userId: 'astraler' },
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

const makeProvider = (baseUrl: string) => new OAuthProvider<Env>({
  apiRoute: '/mcp',
  apiHandler: { fetch: (req: Request, env: Env) => mcpRequest(env, req) },
  defaultHandler: {
    fetch: (req: Request, env: Env) => {
      const p = new URL(req.url).pathname;
      if (p === '/authorize') return authorize(req, env);
      if (p === '/' || p === '/health') return Response.json({ ok: true, service: 'astra-knowledge', mcp: `${baseUrl}/mcp` });
      return new Response('not found', { status: 404 });
    },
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

// A Bearer team key works on /mcp directly (Claude Code, Codex, scripts); everything else goes through OAuth.
export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    if (new URL(req.url).pathname === '/mcp') {
      const h = req.headers.get('Authorization') ?? '';
      const tok = h.startsWith('Bearer ') ? h.slice(7) : '';
      if (env.API_KEY && tok && (await safeEqual(tok, env.API_KEY))) return mcpRequest(env, req);
    }
    provider ??= makeProvider(env.BASE_URL);
    return provider.fetch(req, env, ctx);
  },
};
