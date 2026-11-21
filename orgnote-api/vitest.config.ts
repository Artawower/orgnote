import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./src/parser/__tests__/setup-parser.ts'],
  },
});
