import react from '@vitejs/plugin-react-swc';
import { defineConfig } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Vite configuration for app.aglit.ai (authenticated app)
// Runs on port 6173 in development
// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [
    react({
      jsxRuntime: 'automatic',
      // Ensure production JSX runtime in production builds
      ...(mode === 'production' && {
        jsxImportSource: undefined,
      }),
    }),
  ],
  base: '/',
  server: {
    port: parseInt(process.env.VITE_APP_PORT || '6173'),
    proxy: {
      // Proxy API routes to Cloudflare Worker (production) or local dev server
      '/api': {
        target: process.env.PUBLIC_API_URL || 'https://aglit.ai',
        changeOrigin: true,
        secure: false,
      },
    },
  },
  resolve: {
    alias: {
      '@': '/src',
      '@aglit-ai/types': resolve(__dirname, '../types/src/index.ts'),
    },
  },
  define: {
    // Ensure React production mode - critical for removing debug info
    'process.env.NODE_ENV': JSON.stringify(mode === 'production' ? 'production' : 'development'),
    __DEV__: JSON.stringify(mode !== 'production'),
  },
  build: {
    outDir: 'dist-app',
    // Use esbuild for faster builds, it strips debug info automatically
    minify: 'esbuild',
    sourcemap: false, // Don't generate source maps in production
    commonjsOptions: {
      include: [/node_modules/],
    },
    rollupOptions: {
      // Use same index.html - domain separation is for cookie isolation only
      input: './index.html',
    },
  },
  esbuild: {
    // Keep console logs for debugging, only drop debugger in production
    ...(mode === 'production' && {
      drop: ['debugger'],
    }),
  },
  optimizeDeps: {
    include: ['@aglit-ai/types'],
  },
}));
