import react from '@vitejs/plugin-react-swc';
import { defineConfig } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import type { Plugin } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const localPublicApiTarget = process.env.PUBLIC_API_URL || 'http://localhost:8787';
const localDesktopRuntimeTarget =
  process.env.VITE_DESKTOP_RUNTIME_URL ||
  `http://127.0.0.1:${process.env.SERVER_PORT || process.env.PORT || '49217'}`;
const remoteAccessTarget =
  process.env.REMOTE_CHAT_URL ||
  process.env.VITE_REMOTE_ACCESS_RUNTIME_ORIGIN ||
  `http://127.0.0.1:${process.env.VITE_REMOTE_ACCESS_SERVER_PORT || '49218'}`;

function appHtmlPlugin(): Plugin {
  return {
    name: 'app-html-fallback',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url || '';
        const isAsset = url.includes('.') && !url.endsWith('.html');
        const isApiOrInternal =
          url.startsWith('/@') ||
          url.startsWith('/node_modules') ||
          url.startsWith('/api') ||
          url.startsWith('/devices') ||
          url.startsWith('/workspaces') ||
          url.startsWith('/remote-access/user') ||
          url.startsWith('/remote-access/public') ||
          url.startsWith('/remote-access/workspaces/api') ||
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
      const outDir = resolve(__dirname, 'dist-app');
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
          '# app.aglit.ai is intentionally excluded from search indexing.',
          '',
        ].join('\n'),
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

// Vite configuration for app.aglit.ai (authenticated app)
// Runs on port 6173 in development
// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [
    appHtmlPlugin(),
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
    // Default to IPv4 loopback so local dev is reachable at 127.0.0.1 and localhost.
    // Override with VITE_APP_HOST=0.0.0.0 when LAN/device access is needed.
    host: process.env.VITE_APP_HOST || '127.0.0.1',
    port: parseInt(process.env.VITE_APP_PORT || '6173'),
    proxy: {
      // Proxy API routes to local public-api worker (port 8787) in dev
      // Set PUBLIC_API_URL env var to override (e.g., https://app.aglit.ai for prod testing)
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
      '/remote-access/user/api/session/sync': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
      },
      '/workspaces': {
        target: 'http://localhost:8788',
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
        headers: {
          'x-forwarded-host': 'localhost:8788',
          'x-original-host': 'localhost:8788',
        },
      },
      '^/devices/[^/]+/workspaces/[^/]+/(assets/.*|favicon\\.png|logo-icon\\.png|aglit-splash-screen\\.mp4)$':
        {
          target: localDesktopRuntimeTarget,
          changeOrigin: true,
          secure: false,
          ws: true,
          cookieDomainRewrite: { '*': '' },
          rewrite: path => path.replace(/^\/devices\/[^/]+\/workspaces\/[^/]+\//, '/'),
        },
      '/devices': {
        target: localDesktopRuntimeTarget,
        changeOrigin: true,
        secure: false,
        ws: true,
        cookieDomainRewrite: { '*': '' },
      },
      // Proxy remote-access routes for Anywhere Access chat
      // Set REMOTE_CHAT_URL env var to override
      // ws: true enables WebSocket upgrade proxying for /voice/ws
      '/remote-access/user': {
        target: remoteAccessTarget,
        changeOrigin: true,
        secure: false,
        ws: true,
        cookieDomainRewrite: { '*': '' },
      },
      '/remote-access/public': {
        target: remoteAccessTarget,
        changeOrigin: true,
        secure: false,
        ws: true,
        cookieDomainRewrite: { '*': '' },
      },
      '/remote-access/workspaces/api': {
        target: localPublicApiTarget,
        changeOrigin: true,
        secure: false,
        ws: true,
        cookieDomainRewrite: { '*': '' },
      },
      '/remote-access/assets': {
        target: localDesktopRuntimeTarget,
        changeOrigin: true,
        secure: false,
        cookieDomainRewrite: { '*': '' },
        rewrite: path => path.replace(/^\/remote-access\/assets/, '/assets'),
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
    outDir: 'dist-app',
    // Use esbuild for faster builds, it strips debug info automatically
    minify: 'esbuild',
    sourcemap: false, // Don't generate source maps in production
    commonjsOptions: {
      include: [/node_modules/],
    },
    rollupOptions: {
      // Use app.html as entry point and rename to index.html after build.
      input: './app.html',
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
