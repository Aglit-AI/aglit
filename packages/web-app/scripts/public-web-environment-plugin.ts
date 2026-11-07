import type { Plugin } from 'vite';

const keys = [
  'VITE_DOMAIN_NAME', 'VITE_APP_HOST', 'VITE_PUBLIC_API_BASE_URL', 'VITE_PUBLIC_CHAT_BASE_URL',
  'VITE_OAUTH_CALLBACK_ORIGIN', 'VITE_GOOGLE_WEB_CLIENT_ID', 'VITE_APPLE_CLIENT_ID', 'VITE_CLI_INSTALL_COMMAND', 'VITE_MAC_DOWNLOAD_URL',
  'VITE_WINDOWS_DOWNLOAD_URL', 'VITE_IOS_DOWNLOAD_URL', 'VITE_ANDROID_DOWNLOAD_URL',
] as const;

/** An external, same-origin script permits one UI build with public environment settings. */
export function publicWebEnvironmentPlugin(): Plugin {
  let source = '';
  return {
    name: 'aglit-public-web-environment',
    configResolved(config) {
      const values = Object.fromEntries(keys.flatMap(key => {
        const value = config.env[key];
        return typeof value === 'string' && value.trim() ? [[key, value.trim()]] : [];
      }));
      source = 'window.__AGLIT_PUBLIC_WEB_ENV__=' + JSON.stringify(values).replace(/</g, '\\u003c') + ';\n';
    },
    transformIndexHtml: {order: 'post', handler: () => [
      {tag: 'script', attrs: {src: '/web-environment.js'}, injectTo: 'head-prepend'},
    ]},
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0] !== '/web-environment.js') return next();
        res.writeHead(200, {'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store'});
        res.end(source);
      });
    },
    generateBundle() { this.emitFile({type: 'asset', fileName: 'web-environment.js', source}); },
  };
}
