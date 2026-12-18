import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/contract/**/*.test.ts', 'scripts/**/*.test.ts'],
    exclude: ['**/*.int.test.ts', '**/*.e2e.test.ts', 'node_modules/**'],
    coverage: {
      provider: 'v8',
      include: ['src/domain/**', 'src/application/**', 'src/shipper/core/**'],
      exclude: ['**/*.test.ts', 'src/application/ports/**'],
      thresholds: { lines: 90, branches: 85 },
    },
  },
});
