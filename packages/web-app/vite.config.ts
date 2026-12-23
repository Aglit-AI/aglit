import { buildHomeStructuredData, homeMarketing, webMarketingHeadline } from './src/content/marketingSeo.ts';
import react from '@vitejs/plugin-react-swc';
import { consoleLocales } from '../desktop-app/vite-console-locales';
import { publicWebEnvironmentPlugin } from './scripts/public-web-environment-plugin';
import { buildProvenancePlugin } from './scripts/build-provenance-plugin';
import { outputDirectory, viteCacheDirectory } from './scripts/web-output-paths.cjs';
import { defineConfig, loadEnv } from 'vite';
import type { Plugin, ProxyOptions } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveViteWorktreeConfig } from '../../scripts/dev/vite-worktree-config.cjs';
import { createOperatorViteEnvironmentPlugin, loadOperatorViteEnvironment } from '../../scripts/dev/vite-operator-env.cjs';
import { devFlipResilience } from '../../scripts/dev/vite-dev-flip-resilience.cjs';
import { lastGoodModules } from '../../scripts/dev/vite-last-good-modules.cjs';
import { LOCAL_WEB_VITE_PORT } from '../types/src/local-dev-origins';
import { firstPartyObfuscation } from '../../scripts/deploy/vite-first-party-obfuscation.cjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const worktreeViteConfig = resolveViteWorktreeConfig(
  __dirname,
  'web',
  process.env,
  Number(LOCAL_WEB_VITE_PORT)
);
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
    return 'https://console.aglit.ai';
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

    options.configure?.(proxy, options);
  },
});

function micromarkUtilSymbolAlias(): Plugin {
  return {
    name: 'micromark-util-symbol-compat-alias',
    enforce: 'pre',
    resolveId(source) {
      const specifier = source.split('?')[0];

      if (specifier === 'micromark-util-symbol' || specifier.startsWith('micromark-util-symbol/')) {
        return micromarkUtilSymbolEntry;
      }

      return null;
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode, command }) => {
  const domainEnv = loadOperatorViteEnvironment({packageRoot:__dirname,mode,loadEnv,prefixes:['DOMAIN_NAME','VITE_DOMAIN_NAME']})
    ?? loadEnv(mode, __dirname, ['DOMAIN_NAME','VITE_DOMAIN_NAME']);
  const operatorEnvPlugin = createOperatorViteEnvironmentPlugin({packageRoot:__dirname,mode,loadEnv});
  const obfuscate = command === 'build' && mode === 'production' && process.env.AGLIT_BUILD_OBFUSCATE_FIRST_PARTY === '1';
  return {
  ...worktreeViteConfig,
  cacheDir: viteCacheDirectory('website'),
  logLevel: 'warn', // Only show warnings and errors, hide transformation logs
  plugins: [consoleLocales(), devFlipResilience(), lastGoodModules({ name: 'website' }), {
    name: 'home-marketing-metadata',
    transformIndexHtml: {
      order: 'pre',
      handler: (html: string) => html
        .replaceAll('%AGLIT_HOME_TITLE%', homeMarketing.title)
        .replaceAll('%AGLIT_HOME_DESCRIPTION%', homeMarketing.description)
        .replaceAll('%AGLIT_MARKETING_HEADLINE%', webMarketingHeadline)
        .replaceAll('%AGLIT_MARKETING_DESCRIPTION%', homeMarketing.description)
        .replace('%AGLIT_HOME_STRUCTURED_DATA%', () =>
          `<script type="application/ld+json" id="aglit-seo-structured-data">${JSON.stringify(buildHomeStructuredData('https://aglit.ai')).replaceAll('<', '\\u003c')}</script>`
        ),
    },
  }, ...(operatorEnvPlugin ? [operatorEnvPlugin] : []),publicWebEnvironmentPlugin(),buildProvenancePlugin('website', __dirname), micromarkUtilSymbolAlias(), react(),
    ...(obfuscate ? [firstPartyObfuscation(__dirname, [resolve(__dirname, 'src')])] : [])],
  base: '/',
  server: {
    host: process.env.VITE_WEB_HOST || '127.0.0.1',
    port: worktreeViteConfig.server.port,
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
      // The Worker owns these browser redirects and verifies the installation
      // origin against the incoming host. A local upstream is transport only.
      '^/auth/(?:providers/[a-z][a-z0-9-]{0,47}/(?:start|callback)|game/(?:start|resume|cancel))(?:\\?|$)': {
        target: localPublicApiTarget,
        changeOrigin: !['localhost', '127.0.0.1', '[::1]'].includes(new URL(localPublicApiTarget).hostname),
        secure: false,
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
    },
  },
  resolve: {
    extensions: ['.ts', '.tsx', '.mjs', '.js', '.mts', '.jsx', '.json'],
    dedupe: [
      'react',
      'react-dom',
      'micromark-util-symbol',
      'micromark-util-character',
      'micromark-factory-title',
    ],
    alias: [
      { find: '@aglit-ai/runtime-ui/homepage-demo', replacement: resolve(__dirname, '../runtime-ui/src/homepage-demo.ts') },
      { find: '@aglit-ai/runtime-ui/task-card-metadata', replacement: resolve(__dirname, '../runtime-ui/src/components/tasks/TaskCompactMetadata.tsx') },
      { find: /^@aglit-ai\/crypto\/(.+)$/, replacement: resolve(__dirname, '../crypto/src/$1.ts') },
      { find: /^@aglit-ai\/crypto$/, replacement: resolve(__dirname, '../crypto/src/index.ts') },
      { find: '@aglit-ai/host-setup-shared/customer-host-store', replacement: resolve(__dirname, '../host-setup-shared/src/contracts/customer-host-store.cjs') },
      { find: '@aglit-ai/host-setup-shared/desktop-oauth-callback', replacement: resolve(__dirname, '../host-setup-shared/src/contracts/desktop-oauth-callback.cjs') },
      {
        find: /^micromark-factory-title$/,
        replacement: resolve(__dirname, '../../node_modules/micromark-factory-title/dev/index.js'),
      },
      {
        find: /^@aglit-ai\/types$/,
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
    'import.meta.env.VITE_DOMAIN_NAME': JSON.stringify(domainEnv.VITE_DOMAIN_NAME || domainEnv.DOMAIN_NAME || 'aglit.ai'),
    // Ensure React production mode - critical for removing debug info
    'process.env.NODE_ENV': JSON.stringify(mode === 'production' ? 'production' : 'development'),
    __DEV__: JSON.stringify(mode !== 'production'),
  },
  build: {
    outDir: outputDirectory('website', true),
    emptyOutDir: true,
    // Vite 8 uses the native Oxc minifier.
    minify: 'oxc',
    rolldownOptions: {
      output: {
        minify:
          mode === 'production' ? { compress: { dropConsole: true, dropDebugger: true } } : false,
      },
    },
    sourcemap: false, // Don't generate source maps in production
  },
  optimizeDeps: {
    include: ['@aglit-ai/host-setup-shared/customer-host-store', '@aglit-ai/host-setup-shared/desktop-oauth-callback'],
    // Exclude workspace packages from pre-bundling to enable HMR
    exclude: [
      '@aglit-ai/types',
      '@aglit-ai/public-api-client',
      '@aglit-ai/shared-ui',
      'micromark-factory-title',
      'micromark-util-character',
      'micromark-util-symbol',
    ],
    // Reuse the dependency cache; force only for explicit cache recovery.
    force: process.env.AGLIT_VITE_FORCE_OPTIMIZE_DEPS === '1',
    rolldownOptions: {
      transform: {
        define: {
          'process.env.NODE_ENV': JSON.stringify(
            command === 'serve' ? 'development' : 'production'
          ),
        },
      },
    },
  },
};
});
