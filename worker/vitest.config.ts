import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
// Tests run in plain Node: the OAuth provider's `cloudflare:workers` import is stubbed, D1/R2 come from Miniflare (test/harness.ts).
export default defineConfig({
  resolve: { alias: { 'cloudflare:workers': fileURLToPath(new URL('./test/cf-workers-stub.ts', import.meta.url)) } },
  test: { include: ['test/**/*.test.ts'], testTimeout: 30000, server: { deps: { inline: ['@cloudflare/workers-oauth-provider'] } } },
});
