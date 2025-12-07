import react from '@vitejs/plugin-react-swc';
import { defineConfig } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  logLevel: 'warn', // Only show warnings and errors, hide transformation logs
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
    port: parseInt(process.env.VITE_WEB_APP_PORT || '5173'),
    proxy: {
      // Proxy API routes to local public-api worker (port 8787) in dev
      // Set PUBLIC_API_URL env var to override (e.g., https://aglit.ai for prod testing)
      '/api': {
        target: process.env.PUBLIC_API_URL || 'http://localhost:8787',
        changeOrigin: true,
        secure: false,
        // Rewrite cookie domain for session cookies in dev
        cookieDomainRewrite: { '*': '' },
      },
      '/remote-access/user': {
        target: process.env.REMOTE_CHAT_URL || 'http://localhost:8787',
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
      },
      '/remote-access/public': {
        target: process.env.REMOTE_CHAT_URL || 'http://localhost:8787',
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
      },
      '/agents': {
        target: process.env.REMOTE_CHAT_URL || 'http://localhost:8787',
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
      },
      '/remote-access/user/api/session/sync': {
        target: process.env.REMOTE_CHAT_URL || 'http://localhost:8787',
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
      },
    },
  },
  resolve: {
    alias: {
      '@aglit-ai/types': resolve(__dirname, '../types/src/index.ts'),
      '@aglit-ai/shared-ui': resolve(__dirname, '../shared-ui/src/index.ts'),
      react: resolve(__dirname, 'node_modules/react'),
      'react-dom': resolve(__dirname, 'node_modules/react-dom'),
      'react/jsx-runtime': resolve(__dirname, 'node_modules/react/jsx-runtime.js'),
      'react/jsx-dev-runtime': resolve(__dirname, 'node_modules/react/jsx-dev-runtime.js'),
    },
  },
  define: {
    // Ensure React production mode - critical for removing debug info
    'process.env.NODE_ENV': JSON.stringify(mode === 'production' ? 'production' : 'development'),
    __DEV__: JSON.stringify(mode !== 'production'),
  },
  build: {
    // Use esbuild for faster builds, it strips debug info automatically
    minify: 'esbuild',
    sourcemap: false, // Don't generate source maps in production
    commonjsOptions: {
      include: [/node_modules/],
    },
  },
  optimizeDeps: {
    // Exclude workspace packages from pre-bundling to enable HMR
    exclude: ['@aglit-ai/types', '@aglit-ai/shared-ui'],
    force: true, // Always re-optimize deps to prevent stale cache issues
  },
  esbuild: {
    // Remove console logs and debugger in production
    ...(mode === 'production' && {
      drop: ['console', 'debugger'],
    }),
  },
}));
