import productCopy from '../types/src/product-copy.json';
import productIntro from '../host-setup-shared/src/ui/product-intro-copy.json';
import { webMarketingHeadline } from './src/content/marketingSeo.ts';
import react from '@vitejs/plugin-react-swc';
import { consoleLocales } from '../desktop-app/vite-console-locales';
import { matchRemoteBrowserRoute, REMOTE_ROUTE_PATTERNS } from '../types/src/generated/runtime-api-types';
import { publicWebEnvironmentPlugin } from './scripts/public-web-environment-plugin';
import { buildProvenancePlugin } from './scripts/build-provenance-plugin';
import { outputDirectory, viteCacheDirectory } from './scripts/web-output-paths.cjs';
import { defineConfig, loadEnv } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveViteWorktreeConfig } from '../../scripts/dev/vite-worktree-config.cjs';
import { createOperatorViteEnvironmentPlugin, loadOperatorViteEnvironment } from '../../scripts/dev/vite-operator-env.cjs';
import { devFlipResilience } from '../../scripts/dev/vite-dev-flip-resilience.cjs';
import { lastGoodModules } from '../../scripts/dev/vite-last-good-modules.cjs';
import fs from 'node:fs';
import type { Plugin } from 'vite';
import type { ProxyOptions } from 'vite';
import {
  LOCAL_APP_HOSTNAME,
  LOCAL_APP_VITE_PORT,
  getLocalAppPublicOrigin,
} from '../types/src/local-dev-origins';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const worktreeViteConfig = resolveViteWorktreeConfig(
  __dirname,
  'app',
  process.env,
  Number(LOCAL_APP_VITE_PORT)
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
const productionPublicApiTarget = 'https://console.aglit.ai';
const localDesktopRuntimeTarget =
  process.env.VITE_DESKTOP_RUNTIME_URL ||
  process.env.AGLIT_LOCAL_DESKTOP_RUNTIME_ORIGIN ||
  `http://127.0.0.1:${process.env.SERVER_PORT || process.env.PORT || '49217'}`;
const localAppPublicOrigin =
  process.env.AGLIT_LOCAL_APP_PUBLIC_ORIGIN ||
  getLocalAppPublicOrigin(process.env.AGLIT_LOCAL_APP_HOSTNAME || LOCAL_APP_HOSTNAME);
const localAppPublicUrl = new URL(localAppPublicOrigin);
const localAppBindHost =
  process.env.VITE_APP_BIND_HOST || process.env.AGLIT_LOCAL_APP_BIND_HOST || '127.0.0.1';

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

function appHtmlPlugin(): Plugin {
  return {
    name: 'app-html-fallback',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url || '';
        const isRemoteAccessApi = url.startsWith('/remote-access/api');
        if (
          !isRemoteAccessApi &&
          url.startsWith('/remote-access') &&
          url.indexOf('client=mobile') !== -1
        ) {
          req.url = '/remote-access?client=mobile&embed=mobile&login=1';
        } else if (
          !isRemoteAccessApi &&
          url.startsWith('/remote-access') &&
          !/[?&]login=/.test(url)
        ) {
          req.url = url.includes('?') ? url + '&login=1' : url + '?login=1';
        }
        const isAsset = url.includes('.') && !url.endsWith('.html');
        const isApiOrInternal =
          url.startsWith('/@') ||
          url.startsWith('/node_modules') ||
          url.startsWith('/api') ||
          url.startsWith('/__aglit-prod') ||
          url.startsWith('/auth') ||
          matchRemoteBrowserRoute(url.split('?')[0]) ||
          url.startsWith('/devices') ||
          url.startsWith('/workspaces') ||
          url.startsWith('/remote-access/api') ||
          url.startsWith('/remote-access') ||
          url.startsWith('/remote-access/assets') ||
          url.startsWith('/agents') ||
          url.startsWith('/chats') ||
          url.startsWith('/models') ||
          url.startsWith('/health');

        if (!isAsset && !isApiOrInternal) {
          req.url = '/app.html';
        }
        next();
      });
    },
    closeBundle() {
      const outDir = outputDirectory('app');
      const appHtml = resolve(outDir, 'app.html');
      const indexHtml = resolve(outDir, 'index.html');
      if (fs.existsSync(appHtml)) {
        fs.renameSync(appHtml, indexHtml);
        console.log('Renamed app.html to index.html for Cloudflare Pages');
      }

      const robotsPath = resolve(outDir, 'robots.txt');
      fs.writeFileSync(
        robotsPath,
        [
          '# https://www.robotstxt.org/robotstxt.html',
          'User-agent: *',
          'Disallow: /',
          '',
          '# console.aglit.ai is intentionally excluded from search indexing.',
          '',
        ].join('\n'),
        'utf8'
      );

      const routesPath = resolve(outDir, '_routes.json');
      fs.writeFileSync(
        routesPath,
        JSON.stringify(
          {
            version: 1,
            include: ['/*'],
            exclude: [
              '/agents/*',
              ...Object.values(REMOTE_ROUTE_PATTERNS).flatMap(path => [path, `${path}/`]),
              '/devices/assets/*',
              '/devices/icons/*',
              '/remote-access',
              '/remote-access/*',
              '/health',
            ],
          },
          null,
          2
        ),
        'utf8'
      );

      const headersPath = resolve(outDir, '_headers');
      const xRobotsHeader = 'X-Robots-Tag: noindex, nofollow, noarchive, nosnippet, noimageindex';
      if (fs.existsSync(headersPath)) {
        const current = fs.readFileSync(headersPath, 'utf8');
        if (!current.includes('X-Robots-Tag:')) {
          const updated = `${current.trimEnd()}\n  ${xRobotsHeader}\n`;
          fs.writeFileSync(headersPath, updated, 'utf8');
        }
      } else {
        fs.writeFileSync(headersPath, `/*\n  ${xRobotsHeader}\n`, 'utf8');
      }

      const sitemapPath = resolve(outDir, 'sitemap.xml');
      if (fs.existsSync(sitemapPath)) {
        fs.rmSync(sitemapPath);
      }
    },
  };
}

// Vite configuration for console.aglit.ai (authenticated app)
// Runs on port 6173 in development
// https://vitejs.dev/config/
export default defineConfig(({ mode, command }) => {
  const domainEnv = loadOperatorViteEnvironment({packageRoot:__dirname,mode,loadEnv,prefixes:['DOMAIN_NAME','VITE_DOMAIN_NAME']})
    ?? loadEnv(mode, __dirname, ['DOMAIN_NAME','VITE_DOMAIN_NAME']);
  const operatorEnvPlugin = createOperatorViteEnvironmentPlugin({packageRoot:__dirname,mode,loadEnv});
  return {
  ...worktreeViteConfig,
  cacheDir: viteCacheDirectory('app'),
  plugins: [consoleLocales(), devFlipResilience(), lastGoodModules({ name: 'app' }), { name: 'shared-product-headline', transformIndexHtml: { order: 'pre', handler: (html: string) => html.replaceAll('%AGLIT_PRODUCT_HEADLINE%', productCopy.headline).replaceAll('%AGLIT_MARKETING_HEADLINE%', webMarketingHeadline).replaceAll('%AGLIT_MARKETING_DESCRIPTION%', productIntro.marketingDescription) } }, ...(operatorEnvPlugin ? [operatorEnvPlugin] : []),publicWebEnvironmentPlugin(),buildProvenancePlugin('app', __dirname), appHtmlPlugin(), micromarkUtilSymbolAlias(), react()],
  base: '/',
  server: {
    host: localAppBindHost,
    port: worktreeViteConfig.server.port,
    strictPort: true,
    origin: localAppPublicOrigin,
    allowedHosts: true,
    hmr: {
      host:
        process.env.VITE_APP_HMR_HOST || process.env.AGLIT_LOCAL_APP_HOSTNAME || LOCAL_APP_HOSTNAME,
      clientPort: parseInt(
        process.env.VITE_APP_HMR_PORT ||
          process.env.AGLIT_LOCAL_APP_PUBLIC_PORT ||
          localAppPublicUrl.port ||
          (localAppPublicUrl.protocol === 'https:' ? '443' : '80')
      ),
      protocol: localAppPublicOrigin.startsWith('https://') ? 'wss' : 'ws',
      path: '/__vite_hmr_app',
      overlay: true,
    },
    proxy: {
      // The local Public API owns the authenticated app shell served from
      // /remote-access?login=1. Its hashed app bundle lives under /app-assets,
      // so keep those requests on the same backend instead of letting Vite's
      // SPA fallback return HTML for a JavaScript URL.
      '/app-assets': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
      },
      // Local-only explicit production public API proxy. This lets local dev
      // validate prod auth/device/workspace behavior without changing the
      // normal local API target for the rest of the app.
      '/__aglit-prod': withDevRemoteHtmlProxyFix({
        target: productionPublicApiTarget,
        changeOrigin: true,
        secure: true,
        ws: true,
        cookieDomainRewrite: { '*': '' },
        rewrite: path => path.replace(/^\/__aglit-prod(?=\/|$)/, ''),
        headers: {
          'x-aglit-local-prod-proxy': '1',
        },
      }),
      // Proxy API routes to local public-api worker (port 8787) in dev
      // Set PUBLIC_API_URL env var to override (e.g., https://console.aglit.ai for prod testing)
      '/api': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        // Rewrite cookie domain from localhost:8787 to localhost:6173 for session cookies
        cookieDomainRewrite: { '*': '' },
      },
      '/auth': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
      },
      '/workspaces': {
        target: localAppPublicOrigin,
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
        headers: {
          'x-forwarded-host': new URL(localAppPublicOrigin).host,
          'x-original-host': new URL(localAppPublicOrigin).host,
        },
      },
      '^/devices/[^/]+/(assets/.*|favicon\\.png|logo-icon\\.png|aglit-splash-screen\\.mp4)$': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        ws: true,
        cookieDomainRewrite: { '*': '' },
      },
      [`^(?:${Object.values(REMOTE_ROUTE_PATTERNS).join('|')})/?(?:\\?|$)`]: withDevRemoteHtmlProxyFix({
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        bypass: req => ['GET', 'HEAD'].includes(req.method || '') &&
          (req.headers['sec-fetch-dest'] === 'document' || req.headers.accept?.includes('text/html'))
          ? undefined : req.url,
        cookieDomainRewrite: { '*': '' },
      }),
      '/devices': withDevRemoteHtmlProxyFix({
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        ws: true,
        cookieDomainRewrite: { '*': '' },
      }),
      // Proxy remote-access routes through the public worker in dev to match
      // production, where console.aglit.ai never talks to the desktop runtime
      // directly for browser-hosted remote pages.
      '/remote-access': withDevRemoteHtmlProxyFix({
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        ws: true,
        cookieDomainRewrite: { '*': '' },
      }),
      '/remote-access/api': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        ws: true,
        cookieDomainRewrite: { '*': '' },
      },
      '/remote-access/assets': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
      },
      // Proxy /agents/* to worker - matches production behavior where worker serves chat pages directly
      '/agents': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
      },
      // Proxy /chats/* to worker for chat API calls
      '/chats': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
      },
      // Proxy /models/* to worker for avatar FBX animations
      // The worker proxies these to the desktop app's Vite server
      '/models': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
      },
      // Note: /oauth/callback and /auth/apple/callback are frontend routes handled by React Router
      // They capture the OAuth code/token, then POST to /api/users/create-with-oauth (which IS proxied)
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
      { find: '@aglit-ai/host-setup-shared/customer-host-store', replacement: resolve(__dirname, '../host-setup-shared/src/contracts/customer-host-store.cjs') },
      { find: '@aglit-ai/host-setup-shared/desktop-oauth-callback', replacement: resolve(__dirname, '../host-setup-shared/src/contracts/desktop-oauth-callback.cjs') },
      {
        find: /^micromark-factory-title$/,
        replacement: resolve(__dirname, '../../node_modules/micromark-factory-title/dev/index.js'),
      },
      {
        find: '@',
        replacement: '/src',
      },
      {
        find: '@aglit-ai/types/device-control',
        replacement: resolve(__dirname, '../types/src/device-control.ts'),
      },
      {
        // The optimized CommonJS prompt (via employee-profiles) requires this JSON subpath;
        // package resolution would look for it under types/src/index.ts/ and fail optimization.
        find: '@aglit-ai/types/managed-message-hints.json',
        replacement: resolve(__dirname, '../types/src/managed-message-hints.json'),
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
    ],
  },
  define: {
    'import.meta.env.VITE_DOMAIN_NAME': JSON.stringify(domainEnv.VITE_DOMAIN_NAME || domainEnv.DOMAIN_NAME || 'aglit.ai'),
    // Ensure React production mode - critical for removing debug info
    'process.env.NODE_ENV': JSON.stringify(mode === 'production' ? 'production' : 'development'),
    __DEV__: JSON.stringify(mode !== 'production'),
  },
  build: {
    outDir: outputDirectory('app', true),
    emptyOutDir: true,
    // The public API worker owns /assets/* for the remote desktop bundle. Keep the
    // app-shell chunks on a disjoint path so a worker deploy cannot serve its SPA
    // fallback for a Pages chunk and trigger strict MIME failures.
    assetsDir: 'app-assets',
    // Vite 8 uses the native Oxc minifier.
    minify: 'oxc',
    sourcemap: false, // Don't generate source maps in production
    rolldownOptions: {
      // Use app.html as entry point and rename to index.html after build.
      input: './app.html',
      output: { minify: mode === 'production' ? { compress: { dropDebugger: true } } : false },
    },
  },

  optimizeDeps: {
    // This shared contract is CommonJS source outside node_modules. Serve its
    // optimized ESM wrapper so the browser receives the named export.
    include: ['@aglit-ai/host-setup-shared/customer-host-store', '@aglit-ai/host-setup-shared/desktop-oauth-callback', '@aglit-ai/runtime-api/provider/employee-profiles'],
    exclude: [
      '@aglit-ai/types',
      '@aglit-ai/public-api-client',
      'micromark-util-character',
      'micromark-factory-title',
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
