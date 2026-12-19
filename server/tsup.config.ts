import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/server.ts', 'src/scripts/seed-demo.ts', 'src/scripts/backfill-question-bank.ts'],
  format: 'esm',
  target: 'node20',
  outDir: 'dist',
  clean: true,
  // The shared workspace package ships TypeScript source, so bundle it into the server build.
  noExternal: ['@portal/shared'],
});
