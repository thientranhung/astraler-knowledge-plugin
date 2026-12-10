// Cloudflare Access in front of /authorize (2026-12-10). Access signs the visitor in (email, @astraler.com policy)
// and adds the header Cf-Access-Jwt-Assertion. This file checks that token: RS256 signature against the team's
// public keys, audience (the Access application), issuer (the team domain), expiry, and an email claim.
// Nothing here trusts a bare email header: the Worker is also reachable on workers.dev, where Access is not in front.
export interface Jwk { kid: string; kty: string; alg?: string; n: string; e: string }
export interface AccessConfig { teamDomain: string; aud: string }
export type AccessResult = { ok: true; email: string } | { ok: false; reason: string };

const b64url = (s: string): Uint8Array => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '='));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const json = (s: string): Record<string, unknown> | null => {
  try {
    const v = JSON.parse(new TextDecoder().decode(b64url(s)));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch { return null; }
};

// Pure: the caller supplies the keys and the clock.
export async function verifyAccessJwt(token: string, cfg: AccessConfig, keys: Jwk[], nowSec: number): Promise<AccessResult> {
  const no = (reason: string): AccessResult => ({ ok: false, reason });
  if (!cfg.teamDomain || !cfg.aud) return no('access not configured');
  const parts = token.split('.');
  if (parts.length !== 3) return no('malformed token');
  const head = json(parts[0]), body = json(parts[1]);
  if (!head || !body) return no('malformed token');
  if (head.alg !== 'RS256') return no('wrong algorithm');
  const jwk = keys.find((k) => k.kid === head.kid && k.kty === 'RSA');
  if (!jwk) return no('unknown key');
  let good = false;
  try {
    const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    good = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64url(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  } catch { good = false; }
  if (!good) return no('bad signature');
  const aud = Array.isArray(body.aud) ? body.aud : [body.aud];
  if (!aud.includes(cfg.aud)) return no('wrong audience');
  if (body.iss !== `https://${cfg.teamDomain}`) return no('wrong issuer');
  if (typeof body.exp !== 'number' || body.exp <= nowSec) return no('expired');
  if (typeof body.nbf === 'number' && body.nbf > nowSec + 60) return no('not yet valid');
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!email || !email.includes('@')) return no('no email'); // a service token has no email: people only
  return { ok: true, email };
}

// The team's signing keys, kept an hour per isolate; an unknown kid (key rotation) refetches once.
let cache: { domain: string; keys: Jwk[]; at: number } | undefined;
async function teamKeys(domain: string, force = false): Promise<Jwk[]> {
  if (!force && cache && cache.domain === domain && Date.now() - cache.at < 3_600_000) return cache.keys;
  const r = await fetch(`https://${domain}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error(`access certs: HTTP ${r.status}`);
  const keys = ((await r.json()) as { keys?: Jwk[] }).keys ?? [];
  cache = { domain, keys, at: Date.now() };
  return keys;
}

export async function accessIdentity(req: Request, cfg: AccessConfig): Promise<AccessResult> {
  const token = req.headers.get('Cf-Access-Jwt-Assertion') ?? '';
  if (!token) return { ok: false, reason: 'no access token' };
  if (!cfg.teamDomain || !cfg.aud) return { ok: false, reason: 'access not configured' };
  const now = Math.floor(Date.now() / 1000);
  let res = await verifyAccessJwt(token, cfg, await teamKeys(cfg.teamDomain), now);
  if (!res.ok && res.reason === 'unknown key') res = await verifyAccessJwt(token, cfg, await teamKeys(cfg.teamDomain, true), now);
  return res;
}
