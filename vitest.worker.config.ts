import { defineConfig } from 'vitest/config';

/**
 * Integration tests against the real Worker runtime (workerd) with local D1
 * and R2 through Wrangler. Run with `npm run test:worker` after `npm run build`.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/worker-runtime.test.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
  },
});
