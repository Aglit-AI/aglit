#!/usr/bin/env node
// Build only the existing production notification preview entry, without booting Aglit.
import { createRequire } from 'node:module';
import path from 'node:path';
import { build } from 'vite';

const require = createRequire(import.meta.url);
const repo = path.resolve(import.meta.dirname, '../..');
const root = path.join(repo, 'packages/desktop-app');
const outDir = process.argv[2];
if (!outDir || !path.isAbsolute(outDir))
  throw new Error('Pass an absolute task-owned output directory');
const tailwind = require(path.join(root, 'tailwind.config.cjs'));
await build({
  configFile: false,
  root,
  base: './',
  logLevel: 'warn',
  resolve: {
    alias: {
      '@aglit-ai/shared-ui': path.join(repo, 'packages/shared-ui/src/index.ts'),
      '@aglit-ai/public-api-client': path.join(repo, 'packages/public-api-client/src/index.ts'),
      '@aglit-ai/types': path.join(repo, 'packages/types/src/index.ts'),
      '@/shared': path.join(root, 'shared'),
      '@': path.join(root, 'src'),
    },
  },
  css: {
    postcss: {
      plugins: [
        require('tailwindcss')({
          ...tailwind,
          content: [
            root + '/src/**/*.{ts,tsx}',
            path.join(repo, 'packages/shared-ui/src/**/*.{ts,tsx}'),
          ],
        }),
        require('autoprefixer')(),
      ],
    },
  },
  build: {
    outDir,
    emptyOutDir: false,
    rollupOptions: { input: path.join(root, 'preview-capture.html') },
  },
});
