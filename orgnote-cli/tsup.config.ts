import { copyFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { defineConfig } from 'tsup';

const PARSER_WASM = createRequire(import.meta.url).resolve('orgnote-parser/orgnote_parser_bg.wasm');

const BANNER = `#!/usr/bin/env node
import { createRequire as __piCreateRequire } from 'module';
const require = __piCreateRequire(import.meta.url);`;

export default defineConfig({
  entry: ['src/index.ts'],
  bundle: true,
  clean: true,
  format: ['esm'],
  noExternal: [/.*/],
  outDir: 'dist',
  platform: 'node',
  splitting: false,
  target: 'node22',
  // The bundle has no runtime dependency on orgnote-api, so it carries the parser WASM itself.
  onSuccess: async () => copyFileSync(PARSER_WASM, 'dist/orgnote_parser_bg.wasm'),
  esbuildOptions(options) {
    options.banner = { js: BANNER };
  },
});
