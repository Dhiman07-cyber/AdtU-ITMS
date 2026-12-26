import { defineConfig, configDefaults } from 'vitest/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    alias: {
      '@': path.resolve(rootDir, './src'),
    },
    environment: 'node',
    testTimeout: 15000,
    exclude: [...configDefaults.exclude, 'e2e/**', '.kilo/**', 'tests/**', '.agents/**'],
  },
});
