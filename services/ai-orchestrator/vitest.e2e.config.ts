import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// End-to-end tests start a real PostgreSQL container (Testcontainers). The language model and the
// Kubernetes API are replaced by local stand-ins (test/harness.ts).
export default defineConfig({
  test: {
    include: ['test/**/*.e2e.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});
