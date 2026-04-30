import react from '@vitejs/plugin-react-swc';
import { defineConfig, type Plugin } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * Plugin to serve store.html instead of index.html for SPA routing (dev server)
 * and rename store.html to index.html after build (for Cloudflare Pages)
 */
function storeHtmlPlugin(): Plugin {
  return {
    name: 'store-html-fallback',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        // For navigation requests (not assets), serve store.html
        const url = req.url || '';
        const isAsset = url.includes('.') && !url.endsWith('.html');
        const isApiOrInternal = url.startsWith('/@') || url.startsWith('/node_modules');

        if (!isAsset && !isApiOrInternal) {
          req.url = '/store.html';
        }
        next();
      });
    },
    closeBundle() {
      // After build, rename store.html to index.html for Cloudflare Pages
      const outDir = resolve(__dirname, 'dist-store');
      const storeHtml = resolve(outDir, 'store.html');
      const indexHtml = resolve(outDir, 'index.html');
      if (fs.existsSync(storeHtml)) {
        fs.renameSync(storeHtml, indexHtml);
        console.log('Renamed store.html to index.html for Cloudflare Pages');
      }
    },
  };
}

// Vite configuration for store.aglit.ai (agent store)
// Runs on port 7173 in development
// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [
    storeHtmlPlugin(),
    react({
      jsxRuntime: 'automatic',
      // Ensure production JSX runtime in production builds
      ...(mode === 'production' && {
        jsxImportSource: undefined,
      }),
    }),
  ],
  base: '/',
  // Use store-specific public folder (contains _routes.json for Cloudflare Pages)
  publicDir: 'public-store',
  server: {
    port: parseInt(process.env.VITE_STORE_PORT || '7173'),
    // No proxy - API calls go directly to localhost:8787 (CORS configured)
    // In production, both frontend and API are on store.aglit.ai (same origin)
  },
  resolve: {
    extensions: ['.ts', '.tsx', '.mjs', '.js', '.mts', '.jsx', '.json'],
    alias: {
      'micromark-util-symbol$': resolve(
        __dirname,
        '../../node_modules/micromark-util-symbol/lib/default.js'
      ),
      '@': '/src',
      '@aglit-ai/types': resolve(__dirname, '../types/src/index.ts'),
      '@aglit-ai/types/generated/public-api-types': resolve(
        __dirname,
        '../types/src/generated/public-api-types.ts'
      ),
      '@aglit-ai/public-api-client': resolve(__dirname, '../public-api-client/src/index.ts'),
    },
  },
  define: {
    // Ensure React production mode - critical for removing debug info
    'process.env.NODE_ENV': JSON.stringify(mode === 'production' ? 'production' : 'development'),
    __DEV__: JSON.stringify(mode !== 'production'),
  },
  build: {
    outDir: 'dist-store',
    // Use esbuild for faster builds, it strips debug info automatically
    minify: 'esbuild',
    sourcemap: false, // Don't generate source maps in production
    commonjsOptions: {
      include: [/node_modules/],
    },
    rollupOptions: {
      // Use store.html as entry point
      input: './store.html',
    },
  },
  esbuild: {
    // Keep console logs for debugging, only drop debugger in production
    ...(mode === 'production' && {
      drop: ['debugger'],
    }),
  },
  optimizeDeps: {
    exclude: [
      '@aglit-ai/types',
      '@aglit-ai/public-api-client',
      'micromark-factory-title',
      'micromark-util-symbol',
    ],
    force: true, // Always re-optimize deps to prevent stale cache issues
  },
}));
