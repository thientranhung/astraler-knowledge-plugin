// Not a test: `KB_LOCAL_SERVER=8789 npx vitest run test/local-server.test.ts` serves the real routes (SQLite, fake Vectorize/AI, no Cloudflare)
// until killed, so a client such as knowledge.py can be tried against them. Admin key "admin-key". Data lives in memory. REST only (no OAuth transport).
import { it } from 'vitest';
import { startHttp } from './harness';

it.skipIf(!process.env.KB_LOCAL_SERVER)('serve', async () => {
  const { url } = await startHttp(Number(process.env.KB_LOCAL_SERVER) || 0);
  console.log(`LOCAL KB PRJ: ${url}`);
  await new Promise(() => {});
}, 2 ** 31 - 1);
