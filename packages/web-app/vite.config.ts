import react from '@vitejs/plugin-react-swc';
import { defineConfig } from 'vite';
import type { ProxyOptions } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_WEB_VITE_PORT } from '@aglit-ai/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const localPublicApiTarget =
  process.env.PUBLIC_API_URL ||
  process.env.AGLIT_LOCAL_PUBLIC_API_ORIGIN ||
  `http://localhost:${process.env.AGLIT_LOCAL_PUBLIC_API_PORT || process.env.PUBLIC_API_PORT || '8787'}`;

const withDevRemoteHtmlProxyFix = (options: ProxyOptions): ProxyOptions => ({
  ...options,
  configure(proxy) {
    proxy.on('proxyRes', proxyRes => {
      delete proxyRes.headers['content-security-policy'];
      delete proxyRes.headers['content-security-policy-report-only'];
    });

    options.configure?.(proxy);
  },
});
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
    host: process.env.VITE_WEB_HOST || '127.0.0.1',
    port: parseInt(process.env.VITE_WEB_APP_PORT || process.env.AGLIT_LOCAL_WEB_VITE_PORT || LOCAL_WEB_VITE_PORT),
    strictPort: true,
    proxy: {
      // Proxy API routes to local public-api worker (port 8787) in dev
      // Set PUBLIC_API_URL env var to override (e.g., https://aglit.ai for prod testing)
      '/api': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        // Rewrite cookie domain for session cookies in dev
        cookieDomainRewrite: { '*': '' },
      },
      '/auth': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
      },
      '/remote-access': withDevRemoteHtmlProxyFix({
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        ws: true,
        cookieDomainRewrite: { '*': '' },
      }),
      '/agents': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
      },
      '/remote-access/api/session/sync': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
      },
    },
  },
  resolve: {
    extensions: ['.ts', '.tsx', '.mjs', '.js', '.mts', '.jsx', '.json'],
    alias: {
      'micromark-util-symbol$': resolve(
        __dirname,
        '../../node_modules/micromark-util-symbol/lib/default.js'
      ),
      '@aglit-ai/types': resolve(__dirname, '../types/src/index.ts'),
      '@aglit-ai/types/generated/public-api-types': resolve(
        __dirname,
        '../types/src/generated/public-api-types.ts'
      ),
      '@aglit-ai/public-api-client': resolve(__dirname, '../public-api-client/src/index.ts'),
      '@aglit-ai/shared-ui': resolve(__dirname, '../shared-ui/src/index.ts'),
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
    exclude: [
      '@aglit-ai/types',
      '@aglit-ai/public-api-client',
      '@aglit-ai/shared-ui',
      'micromark-factory-title',
      'micromark-util-symbol',
    ],
    force: true, // Always re-optimize deps to prevent stale cache issues
  },
  esbuild: {
    // Remove console logs and debugger in production
    ...(mode === 'production' && {
      drop: ['console', 'debugger'],
    }),
  },
}));
