/**
 * Vite configuration for the API backend with HMR support.
 *
 * This enables Hot Module Replacement for the Express server,
 * allowing route handlers and services to update without full restart.
 */

import { defineConfig } from 'vite';
import path from 'path';

// Native modules that should not be bundled
const externalModules = [
  // Workspace packages (pre-built as CommonJS)
  '@aglit-ai/crypto',
  '@aglit-ai/types',
  '@aglit-ai/published-agents',
  '@aglit-ai/web-and-app-tools',

  // Electron (not used in standalone mode but may be imported)
  'electron',

  // Native addons
  'better-sqlite3',
  'node-pty',
  'sharp',
  'onnxruntime-node',

  // Playwright (has native bindings)
  'playwright',

  // FFmpeg
  'fluent-ffmpeg',
  '@ffmpeg-installer/ffmpeg',

  // Other native/problematic modules
  'get-windows',
  '@mapbox/node-pre-gyp',
  'mock-aws-s3',
  'aws-sdk',
  'nock',
  'ws',
  'semver',
  'detect-libc',
  '@xenova/transformers',
  '@hurdlegroup/robotjs',

  // Playwright plugins (optional)
  'playwright-extra-plugin-stealth',
  'puppeteer-extra-plugin-stealth',

  // Node built-ins that shouldn't be bundled
  'child_process',
  'fs',
  'path',
  'os',
  'crypto',
  'http',
  'https',
  'net',
  'stream',
  'util',
  'events',
  'url',
  'querystring',
  'buffer',
  'assert',
  'zlib',
  'tty',
  'dns',
  'dgram',
  'cluster',
  'readline',
  'repl',
  'vm',
  'v8',
  'worker_threads',
  'perf_hooks',
  'async_hooks',
  'inspector',
  'trace_events',
  'string_decoder',
  'timers',
  'constants',
  'module',
];

export default defineConfig({
  // Server configuration for HMR
  server: {
    // HMR settings
    hmr: {
      // Use WebSocket for HMR communication
      protocol: 'ws',
    },
    // Watch settings
    watch: {
      // Ignore node_modules to avoid performance issues
      ignored: ['**/node_modules/**', '**/dist/**'],
    },
  },

  // Build configuration
  build: {
    // Build for Node.js
    ssr: true,
    target: 'node20',

    // Output directory
    outDir: 'dist',

    // Generate source maps for debugging
    sourcemap: true,

    // Don't minify in dev
    minify: false,

    // Rollup options
    rollupOptions: {
      // Entry point
      input: path.resolve(__dirname, 'src/server.ts'),

      // External modules (native addons, etc.)
      external: externalModules,

      output: {
        // Use CommonJS format for Node.js compatibility
        format: 'cjs',
        entryFileNames: '[name].js',
      },
    },

    // Library mode settings
    lib: {
      entry: path.resolve(__dirname, 'src/server.ts'),
      formats: ['cjs'],
      fileName: 'server',
    },
  },

  // Resolve configuration
  resolve: {
    // Alias for cleaner imports
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },

  // Define environment variables
  define: {
    // Mark as Node.js environment
    'process.env.VITE_SSR': JSON.stringify('true'),
  },

  // Optimization settings
  optimizeDeps: {
    // Don't pre-bundle these modules
    exclude: externalModules,
  },

  // SSR-specific settings
  ssr: {
    // Don't externalize anything except native modules
    // This allows Vite to process TypeScript and handle HMR
    noExternal: true,

    // But do externalize native modules
    external: externalModules,
  },

  // esbuild settings for TypeScript
  esbuild: {
    // Keep names for better stack traces
    keepNames: true,
    // Target Node.js
    target: 'node20',
    // Support decorators (for tsyringe)
    tsconfigRaw: {
      compilerOptions: {
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
      },
    },
  },
});
