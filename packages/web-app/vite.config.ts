import react from '@vitejs/plugin-react-swc';
import { defineConfig } from 'vite';
import type { Plugin, ProxyOptions } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCAL_WEB_VITE_PORT } from '@aglit-ai/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const micromarkUtilSymbolEntry = resolve(
  __dirname,
  '../../node_modules/micromark-util-symbol/lib/default.js'
);

const resolvePublicApiProxyTarget = (): string => {
  const explicitTarget = process.env.PUBLIC_API_URL || process.env.AGLIT_LOCAL_PUBLIC_API_ORIGIN;
  if (explicitTarget) {
    return explicitTarget;
  }

  const targetMode = (
    process.env.AGLIT_PUBLIC_API_PROXY_TARGET ||
    process.env.AGLIT_DEV_PUBLIC_API_TARGET ||
    ''
  )
    .trim()
    .toLowerCase();

  if (targetMode === 'production' || targetMode === 'prod' || targetMode === 'remote') {
    return 'https://app.aglit.ai';
  }

  return `http://localhost:${process.env.AGLIT_LOCAL_PUBLIC_API_PORT || process.env.PUBLIC_API_PORT || '8787'}`;
};

const localPublicApiTarget = resolvePublicApiProxyTarget();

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

function micromarkUtilSymbolAlias(): Plugin {
  return {
    name: 'micromark-util-symbol-compat-alias',
    enforce: 'pre',
    resolveId(source) {
      const specifier = source.split('?')[0];

      if (
        specifier === 'micromark-util-symbol' ||
        specifier.startsWith('micromark-util-symbol/')
      ) {
        return micromarkUtilSymbolEntry;
      }

      return null;
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode, command }) => ({
  logLevel: 'warn', // Only show warnings and errors, hide transformation logs
  plugins: [
    micromarkUtilSymbolAlias(),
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
    allowedHosts: true,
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
    dedupe: ['micromark-util-symbol', 'micromark-util-character', 'micromark-factory-title'],
    alias: [
      {
        find: /^micromark-factory-title$/,
        replacement: resolve(__dirname, '../../node_modules/micromark-factory-title/dev/index.js'),
      },
      {
        find: '@aglit-ai/types',
        replacement: resolve(__dirname, '../types/src/index.ts'),
      },
      {
        find: '@aglit-ai/types/generated/public-api-types',
        replacement: resolve(__dirname, '../types/src/generated/public-api-types.ts'),
      },
      {
        find: /^@aglit-ai\/public-api-client\/(.+)$/,
        replacement: resolve(__dirname, '../public-api-client/src/$1.ts'),
      },
      {
        find: '@aglit-ai/public-api-client',
        replacement: resolve(__dirname, '../public-api-client/src/index.ts'),
      },
      {
        find: '@aglit-ai/shared-ui',
        replacement: resolve(__dirname, '../shared-ui/src/index.ts'),
      },
    ],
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
      'micromark-util-character',
      'micromark-util-symbol',
    ],
    force: true, // Always re-optimize deps to prevent stale cache issues
    esbuildOptions: {
      define: {
        'process.env.NODE_ENV': JSON.stringify(command === 'serve' ? 'development' : 'production'),
      },
    },
  },
  esbuild: {
    // Remove console logs and debugger in production
    ...(mode === 'production' && {
      drop: ['console', 'debugger'],
    }),
  },
  cacheDir: 'node_modules/.vite-web',
}));
