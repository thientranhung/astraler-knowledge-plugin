import { describe, expect, it, beforeAll } from 'vitest';
import { verifyAccessJwt, type Jwk } from '../src/access';

const cfg = { teamDomain: 'team.cloudflareaccess.com', aud: 'aud-knowledge' };
const NOW = 1_800_000_000;
const enc = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');
let keys: Jwk[] = [];
let priv: CryptoKey, otherPriv: CryptoKey;

async function pair() {
  return (await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
}
async function sign(payload: Record<string, unknown>, o: { key?: CryptoKey; kid?: string; alg?: string } = {}): Promise<string> {
  const data = `${enc({ alg: o.alg ?? 'RS256', kid: o.kid ?? 'k1' })}.${enc(payload)}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', o.key ?? priv, new TextEncoder().encode(data));
  return `${data}.${Buffer.from(sig).toString('base64url')}`;
}
const claims = (over: Record<string, unknown> = {}) => ({
  aud: ['aud-knowledge'], iss: 'https://team.cloudflareaccess.com', exp: NOW + 600, iat: NOW - 10, email: 'Thien@Astraler.com', ...over,
});

beforeAll(async () => {
  const a = await pair(), b = await pair();
  priv = a.privateKey; otherPriv = b.privateKey;
  const jwk = (await crypto.subtle.exportKey('jwk', a.publicKey)) as JsonWebKey;
  keys = [{ kid: 'k1', kty: 'RSA', alg: 'RS256', n: jwk.n!, e: jwk.e! }];
});

describe('verifyAccessJwt', () => {
  it('accepts a valid token and lowercases the email', async () => {
    expect(await verifyAccessJwt(await sign(claims()), cfg, keys, NOW)).toEqual({ ok: true, email: 'thien@astraler.com' });
  });
  it('accepts aud given as a string', async () => {
    expect((await verifyAccessJwt(await sign(claims({ aud: 'aud-knowledge' })), cfg, keys, NOW)).ok).toBe(true);
  });
  const bad: [string, () => Promise<string>, string][] = [
    ['another application (aud)', () => sign(claims({ aud: ['aud-spark-docs'] })), 'wrong audience'],
    ['another team (iss)', () => sign(claims({ iss: 'https://evil.cloudflareaccess.com' })), 'wrong issuer'],
    ['expired', () => sign(claims({ exp: NOW - 1 })), 'expired'],
    ['no exp', () => sign(claims({ exp: undefined })), 'expired'],
    ['signed by another key', () => sign(claims(), { key: otherPriv }), 'bad signature'],
    ['unknown kid', () => sign(claims(), { kid: 'k9' }), 'unknown key'],
    ['alg none', async () => `${enc({ alg: 'none', kid: 'k1' })}.${enc(claims())}.`, 'wrong algorithm'],
    ['service token without email', () => sign(claims({ email: undefined, common_name: 'svc' })), 'no email'],
    ['garbage', async () => 'not-a-jwt', 'malformed token'],
    ['empty', async () => '', 'malformed token'],
  ];
  for (const [name, make, reason] of bad) {
    it(`refuses: ${name}`, async () => {
      expect(await verifyAccessJwt(await make(), cfg, keys, NOW)).toEqual({ ok: false, reason });
    });
  }
  it('refuses a tampered payload', async () => {
    const t = (await sign(claims())).split('.');
    t[1] = enc(claims({ email: 'attacker@astraler.com' }));
    expect(await verifyAccessJwt(t.join('.'), cfg, keys, NOW)).toEqual({ ok: false, reason: 'bad signature' });
  });
  it('refuses everything when Access is not configured', async () => {
    expect(await verifyAccessJwt(await sign(claims()), { teamDomain: '', aud: '' }, keys, NOW)).toEqual({ ok: false, reason: 'access not configured' });
  });
});
