#!/usr/bin/env node
// Admin for ONE KB Prj instance. Talks to the Worker's /admin/* routes, which need that instance's API_KEY.
//
//   KB_URL=https://<slug>.knowledge.astraler.com KB_API_KEY=... node scripts/admin.mjs token issue <label> read|write
//   node scripts/admin.mjs token revoke <label> [read|write]
//   node scripts/admin.mjs token list              metadata only, never a token
//   node scripts/admin.mjs stats
//
// token issue prints the token ONCE; only its SHA-256 is stored. write = the PM pushes (knowledge.py); read = a reader's key
// for /authorize or the fixed Authorization header. label says who holds it (e.g. lumo-pm, lumo-dev-team) and becomes the
// asker's name in ask_pm.
// KB_URL and KB_API_KEY are required on purpose: no default instance, no Keychain lookup, so a test run cannot reach a real KB by accident.
// Node 20+, no dependencies.
const [group, action, ...rest] = process.argv.slice(2);
const BASE = process.env.KB_URL?.replace(/\/$/, '');
const KEY = process.env.KB_API_KEY;
if (!BASE || !KEY) { console.error('KB_URL and KB_API_KEY are required (no defaults, on purpose).'); process.exit(2); }
const usage = () => { console.error('see the header of scripts/admin.mjs for commands'); process.exit(2); };

async function call(method, path, body) {
  const r = await fetch(`${BASE}${path}`, { method, headers: { Authorization: `Bearer ${KEY}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { console.error(`HTTP ${r.status} ${JSON.stringify(j)}`); process.exit(1); }
  return j;
}

if (group === 'token' && action === 'issue') {
  const role = rest.at(-1);
  if (rest.length < 2 || !['read', 'write'].includes(role)) usage();
  const r = await call('POST', '/admin/tokens', { label: rest.slice(0, -1).join(' '), role });
  console.log(`label "${r.label}", role ${r.role}\ntoken (shown once, not stored): ${r.token}`);
} else if (group === 'token' && action === 'revoke') {
  if (rest.length < 1) usage();
  const role = ['read', 'write'].includes(rest.at(-1)) && rest.length > 1 ? rest.at(-1) : undefined;
  console.log(await call('POST', '/admin/tokens/revoke', { label: (role ? rest.slice(0, -1) : rest).join(' '), role }));
} else if (group === 'token' && action === 'list') console.table(await call('GET', '/admin/tokens'));
else if (group === 'stats') console.log(await call('GET', '/admin/stats'));
else usage();
