import { mobileFolderSyncPlugin } from '../../scripts/mobile/folder-sync-vite-plugin.cjs';
import type { IncomingMessage, ServerResponse } from 'http';
import { devChatDocumentRequest } from '../runtime-ui/src/utils/devChatDocumentRequest';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import react from '@vitejs/plugin-react-swc';
import { firstPartyObfuscation } from '../../scripts/deploy/vite-first-party-obfuscation.cjs';
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import type { Plugin, ProxyOptions, UserConfig } from 'vite';
import path from 'path';
import { defineConfig, loadEnv, normalizePath } from 'vite';
import { resolveViteWorktreeConfig } from '../../scripts/dev/vite-worktree-config.cjs';
import { createOperatorViteEnvironmentPlugin, loadOperatorViteEnvironment } from '../../scripts/dev/vite-operator-env.cjs';
import { operatorConfigurationRoots, readOperatorFile } from '../../scripts/deploy/pipeline-operator-config.cjs';

const { resolveDevRemoteAccessOrigin, shouldUsePackagedDataOwner } =
  require('./scripts/dev-user-data') as {
    resolveDevRemoteAccessOrigin: (env: Record<string, string | undefined>) => string;
    shouldUsePackagedDataOwner: (env: Record<string, string | undefined>) => boolean;
  };

const reactPath = fs.realpathSync(path.resolve(__dirname, '../../node_modules/react'));
const reactDomPath = fs.realpathSync(path.resolve(__dirname, '../../node_modules/react-dom'));
const monorepoNodeModulesPath = path.resolve(__dirname, '../../node_modules');
const customerHostSourceRoots = [
  path.resolve(__dirname, '..'),
  monorepoNodeModulesPath,
  // Isolated checkouts can reuse dependencies through a symlink. Vite
  // resolves asset requests to the real directory before checking access.
  fs.realpathSync(monorepoNodeModulesPath),
  // Task-local installs can link individual packages instead of this directory.
  // Vite's own client and React must remain inside the admitted dependency roots.
  path.dirname(reactPath),
  path.dirname(reactDomPath),
  ...(fs.existsSync(path.resolve(__dirname, 'node_modules'))
    ? [fs.realpathSync(path.resolve(__dirname, 'node_modules'))]
    : []),
];

const highlightJsPath = path.resolve(monorepoNodeModulesPath, 'highlight.js');

// The runtime types barrel exports many feature contracts. Serve it as one
// optimized dependency instead of hundreds of browser requests; invalidate by
// actual source bytes and restart Vite when those workspace bytes change.
const runtimeTypesRoot = path.resolve(__dirname, '../types/src');
function runtimeTypesSourceHash(): string {
  const hash = createHash('sha256');
  const visit = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile() && /\.(?:ts|tsx|js|json)$/.test(entry.name)) {
        hash.update(path.relative(runtimeTypesRoot, file).replace(/\\/g, '/'));
        hash.update('\0');
        hash.update(fs.readFileSync(file));
        hash.update('\0');
      }
    }
  };
  visit(runtimeTypesRoot);
  return hash.digest('hex');
}
function runtimeTypesDependencyRefresh(): Plugin {
  return {
    name: 'aglit-runtime-types-dependency-refresh',
    apply: 'serve',
    configureServer(server) {
      let current = runtimeTypesSourceHash();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onChange = (file: string) => {
        const relative = path.relative(runtimeTypesRoot, file);
        if (relative.startsWith('..') || path.isAbsolute(relative)) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
          const next = runtimeTypesSourceHash();
          if (next === current) return;
          current = next;
          console.info('[startup] Runtime contracts changed; refreshing interface dependencies');
          void server.restart().catch(error => server.config.logger.error(String(error)));
        }, 150);
      };
      server.watcher.add(runtimeTypesRoot);
      server.watcher.on('change', onChange).on('add', onChange).on('unlink', onChange);
      server.httpServer?.once('close', () => {
        clearTimeout(timer);
        server.watcher.off('change', onChange).off('add', onChange).off('unlink', onChange);
      });
    },
  };
}

const DEFAULT_PRODUCTION_PUBLIC_API_BASE_URL = 'https://console.aglit.ai/api';
const sourceHostUi = process.env.AGLIT_SOURCE_HOST_UI === '1';

// The native source snapshot records disk files. React's refresh endpoint is a
// virtual module with an absolute-looking file ID; resolve the same installed
// vendor runtime to its real file instead of treating it as authored source.
function customerHostReactRefreshRuntime(): Plugin {
  const runtime = path.join(path.dirname(createRequire(path.join(__dirname, 'package.json')).resolve('@vitejs/plugin-react-swc')), 'refresh-runtime.js');
  // Vite import analysis gives component imports this file URL. Its HTML
  // preamble bypasses import analysis: keep hook injection and registrations
  // on the same ESM instance (including Windows drive-letter paths).
  const runtimeUrl = path.posix.join('/@fs/', normalizePath(runtime));
  return {
    name: 'aglit-host-react-refresh-file', enforce: 'pre',
    resolveId(id) { if (id === '/@react-refresh') return runtime; },
    load(id) {
      if (id === runtime) return fs.readFileSync(runtime, 'utf8').replace(/__README_URL__/g, 'https://github.com/vitejs/vite-plugin-react/tree/main/packages/plugin-react-swc');
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        return html.replace(
          /(<script\b[^>]*\btype=["']module["'][^>]*>)([\s\S]*?)(<\/script\s*>)/gi,
          (_script, open: string, body: string, close: string) => open + body.replace(
            /(\bimport\s*\{\s*injectIntoGlobalHook\s*\}\s*from\s*)(["'])\/@react-refresh\2/g,
            (_import: string, prefix: string) => prefix + JSON.stringify(runtimeUrl)
          ) + close
        );
      },
    },
  };
}

// Observation only: these reports grant no source/native authority, and
// afterUpdate means Vite applied an update, not that React committed a render.
function customerHostHmrObservation(): Plugin {
  const event = 'aglit:source-hmr-observation';
  const stages = ['ready', 'beforeUpdate', 'afterUpdate', 'error'];
  let remaining = 128;
  const report = (record: Record<string, unknown>) => {
    if (remaining <= 0) return;
    remaining -= 1;
    console.info(JSON.stringify({ kind: 'aglit-source-hmr-observation-v1', ...record }));
  };
  return {
    name: 'aglit-source-hmr-observation',
    apply: 'serve',
    transformIndexHtml() {
      return [{ tag: 'script', attrs: { type: 'module' }, injectTo: 'head', children: `
import { createHotContext } from '/@vite/client';
const hot = createHotContext('/__aglit_source_hmr_observation');
let sequence = 0;
const report = stage => {
  if (sequence < 128) hot.send(${JSON.stringify(event)}, { version: 1, stage, sequence: ++sequence });
};
hot.on('vite:beforeUpdate', () => report('beforeUpdate'));
hot.on('vite:afterUpdate', () => report('afterUpdate'));
hot.on('vite:error', () => report('error'));
report('ready');
` }];
    },
    configureServer(server) {
      const sequences = new WeakMap<object, number>();
      const clients = new WeakMap<object, number>();
      let nextClient = 0;
      let captureReports = 64;
      server.ws.on('aglit:desktop-capture-observation', (value: unknown) => {
        if (captureReports <= 0 || !value || typeof value !== 'object' || Array.isArray(value)) return;
        const payload = value as Record<string, unknown>;
        if (Object.keys(payload).sort().join(',') !== 'audioTracks,liveAudioTracks,path,reason,requestedAudio,sequence,stage,version' ||
            payload.version !== 1 || typeof payload.path !== 'string' || !['display-media','source-id','ipc-frame'].includes(payload.path) ||
            typeof payload.stage !== 'string' || !['ready','skip-api','skip-target','target','request','progress'].includes(payload.stage) ||
            typeof payload.reason !== 'string' || !['none','not-allowed','not-readable','aborted','timeout','target-rejected','other'].includes(payload.reason) ||
            typeof payload.requestedAudio !== 'boolean' || !['sequence','audioTracks','liveAudioTracks'].every(key => typeof payload[key] === 'number' && Number.isSafeInteger(payload[key])) ||
            Number(payload.sequence) < 1 || Number(payload.sequence) > 32 || Number(payload.audioTracks) < 0 || Number(payload.audioTracks) > 16 ||
            Number(payload.liveAudioTracks) < 0 || Number(payload.liveAudioTracks) > Number(payload.audioTracks)) return;
        captureReports--;
        console.info(JSON.stringify({kind:'aglit-desktop-capture-observation-v1', ...payload}));
      });
      let previewReports = 64;
      server.ws.on('aglit:native-preview-observation', (value: unknown) => {
        if (previewReports <= 0 || !value || typeof value !== 'object' || Array.isArray(value)) return;
        const payload = value as Record<string, unknown>;
        if (Object.keys(payload).sort().join(',') !== 'binding,current,decoded,demand,device,frame,keyHash,scope,sequence,stage,version' ||
            payload.version !== 1 || typeof payload.stage !== 'string' || !['publisher','consumer','sample','stored'].includes(payload.stage) ||
            typeof payload.device !== 'string' || !['missing','presentation','device'].includes(payload.device) ||
            !['scope','binding','decoded','demand','current','frame'].every(key => typeof payload[key] === 'boolean') ||
            payload.keyHash !== null && (typeof payload.keyHash !== 'string' || !/^[a-f0-9]{16}$/.test(payload.keyHash)) ||
            !Number.isSafeInteger(payload.sequence) || Number(payload.sequence) < 1 || Number(payload.sequence) > 32) return;
        previewReports--;
        console.info(JSON.stringify({ kind: 'aglit-native-preview-observation-v1', ...payload }));
      });
      server.ws.on(event, (value: unknown, client) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        const payload = value as Record<string, unknown>;
        if (Object.keys(payload).sort().join(',') !== 'sequence,stage,version' || payload.version !== 1 ||
            typeof payload.stage !== 'string' || !stages.includes(payload.stage) ||
            typeof payload.sequence !== 'number' || !Number.isSafeInteger(payload.sequence) || payload.sequence < 1 || payload.sequence > 128 ||
            payload.sequence <= (sequences.get(client) ?? 0)) return;
        let ordinal = clients.get(client);
        if (ordinal === undefined) {
          if (nextClient >= 128) return;
          ordinal = ++nextClient;
          clients.set(client, ordinal);
        }
        sequences.set(client, payload.sequence);
        report({ stage: payload.stage, sequence: payload.sequence, client: ordinal });
      });
    },
    handleHotUpdate(context) {
      const file = context.file.replace(/\\/g, '/');
      const family = file.endsWith('/src/components/setup/CustomerHostConsolePage.tsx') ? 'native-console' :
        file.endsWith('/src/components/chat/new-chat/NewChatComposer.tsx') ? 'composer' :
        file.endsWith('/src/components/chat/PastedContentInput.tsx') ? 'content-input' : 'other';
      report({ stage: 'source-update', family, modules: Math.min(context.modules.length, 1000) });
    },
  };
}


const isDisabledFlag = (value: string | undefined): boolean => {
  return ['0', 'false', 'no', 'off'].includes(
    String(value || '')
      .trim()
      .toLowerCase()
  );
};

const isEnabledFlag = (value: string | undefined): boolean => {
  return ['1', 'true', 'yes', 'on'].includes(
    String(value || '')
      .trim()
      .toLowerCase()
  );
};

const LOCAL_DESKTOP_VITE_HMR_PATH = '/__vite_hmr_desktop';
const LOCAL_PUBLIC_HMR_CLIENT_PORT = 443;

const isBrowserPublicDevHostname = (hostname: string): boolean => {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === 'console.aglit.app' ||
    normalized.endsWith('.aglit.app') ||
    normalized === 'console.aglit.test' ||
    normalized.endsWith('.aglit.test') ||
    normalized === 'app.localhost' ||
    (normalized.endsWith('.localhost') && normalized !== 'localhost')
  );
};

const rewriteViteClientHmrForPublicHttpsOrigin = (): Plugin => ({
  name: 'aglit-rewrite-vite-client-hmr-for-public-https',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const pathname = String(req.url || '').split('?')[0];
      if (pathname !== '/@vite/client') {
        next();
        return;
      }
      const forwardedHost = String(
        req.headers['x-forwarded-host'] || req.headers['x-original-host'] || req.headers.host || ''
      );
      const hostname = forwardedHost.split(':')[0].toLowerCase();
      if (!isBrowserPublicDevHostname(hostname)) {
        next();
        return;
      }

      const chunks: Buffer[] = [];
      const originalEnd = res.end.bind(res);
      res.write = ((
        chunk: unknown,
        encoding?: BufferEncoding | ((error?: Error | null) => void),
        cb?: (error?: Error | null) => void
      ) => {
        if (typeof encoding === 'function') {
          cb = encoding;
          encoding = undefined;
        }
        if (chunk) {
          chunks.push(
            Buffer.isBuffer(chunk)
              ? chunk
              : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : undefined)
          );
        }
        cb?.(null);
        return true;
      }) as typeof res.write;
      res.end = ((
        chunk?: unknown,
        encoding?: BufferEncoding | ((error?: Error | null) => void),
        cb?: (error?: Error | null) => void
      ) => {
        if (typeof encoding === 'function') {
          cb = encoding;
          encoding = undefined;
        }
        if (chunk) {
          chunks.push(
            Buffer.isBuffer(chunk)
              ? chunk
              : Buffer.from(String(chunk), typeof encoding === 'string' ? encoding : undefined)
          );
        }
        let body = Buffer.concat(chunks).toString('utf8');
        body = body
          .replace(/const hmrPort = [^;]+;/, `const hmrPort = ${LOCAL_PUBLIC_HMR_CLIENT_PORT};`)
          .replace(/const socketProtocol = null \|\|/, 'const socketProtocol = "wss" ||');
        if (!res.headersSent) {
          res.setHeader('Content-Length', Buffer.byteLength(body));
          res.removeHeader('Content-Encoding');
        }
        return originalEnd(body, 'utf8', cb);
      }) as typeof res.end;
      next();
    });
  },
});

const localToolExecutePathPattern =
  /^\/api\/agents\/[^/]+(?:\/(?:v[^/]+|latest))?\/tools\/execute$/;

const readJsonBody = (req: IncomingMessage): Promise<unknown> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on('error', reject);
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(error);
      }
    });
  });

const sendJson = (res: ServerResponse, statusCode: number, payload: unknown): void => {
  res.statusCode = statusCode;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(payload));
};

const localSdkToolExecutionBridge = () => ({
  name: 'aglit-local-sdk-tool-execution-bridge',
  configureServer(server: any) {
    server.middlewares.use(async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
      const method = String(req.method || '').toUpperCase();
      const pathname = new URL(req.url || '/', 'http://localhost').pathname;
      if (method !== 'POST' || !localToolExecutePathPattern.test(pathname)) {
        next();
        return;
      }

      try {
        // This bridge is development-only; production UI compilation must not
        // depend on a compiled local SDK entrypoint.
        const { callLocalSdkIpc } = createRequire(path.join(__dirname, 'package.json'))(
          '@aglit-ai/sdk'
        ) as typeof import('@aglit-ai/sdk');
        const body = await readJsonBody(req);
        const result = await callLocalSdkIpc({
          method: 'POST',
          path: pathname.replace(/^\/api/, ''),
          body,
        });
        sendJson(res, 200, result ?? null);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn('[Vite LocalSDK] Failed to execute tool via local SDK IPC:', message);
        sendJson(res, 502, {
          error: 'local_sdk_ipc_failed',
          message,
        });
      }
    });
  },
});

const loadMonorepoEnv = (mode: string): Record<string, string> => {
  if (sourceHostUi) return {};
  const envFileName = mode === 'production' ? '.env.production' : '.env.development';
  const operatorRoots = process.env.AGLIT_PIPELINE_SOURCE_COMMIT === undefined ? null : operatorConfigurationRoots({sourceRoot:path.resolve(__dirname,'../..'),packagePath:'packages/desktop-app'});
  const envFilePath = path.join(operatorRoots?.operatorRoot ?? path.resolve(__dirname,'../..'), envFileName);

  if (!fs.existsSync(envFilePath)) {
    console.warn(`⚠️  No ${envFileName} found at ${envFilePath}. Falling back to defaults.`);
    return {};
  }

  const parsed = dotenv.parse(operatorRoots ? readOperatorFile(envFilePath,{bound:true,optional:false})! : fs.readFileSync(envFilePath));
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof process.env[key] === 'undefined') {
      process.env[key] = value;
    }
  }
  return parsed;
};

export default defineConfig(async ({ mode, command }): Promise<UserConfig> => {
  if (sourceHostUi && command !== 'serve') throw new Error('Original Host source UI is serve-only');
  // The original Store renderer uses its existing native SDK. Its source server
  // neither imports operator secrets nor selects a competing runtime/API.
  const monorepoEnv = loadMonorepoEnv(mode);
  const baseEnv = sourceHostUi ? {} : loadOperatorViteEnvironment({packageRoot:__dirname,mode,loadEnv,prefixes:'',allowEmptyPrefix:true}) ?? loadEnv(mode, __dirname, '');
  const operatorEnvPlugin = sourceHostUi ? null : createOperatorViteEnvironmentPlugin({packageRoot:__dirname,mode,loadEnv});
  const env: Record<string, string | undefined> = sourceHostUi
    ? { NODE_ENV: 'development', AGLIT_SOURCE_HOST_UI: '1', AGLIT_LOCAL_DEV_BUILD: '1', AGLIT_DEV_WITH_PUBLIC_API: '1', AGLIT_LOCAL_PUBLIC_API_ORIGIN: 'http://127.0.0.1:8787', VITE_DESKTOP_APP_PORT: '5174', ...(process.env.AGLIT_DEV_COMPUTER_USE_ROOT ? {AGLIT_DEV_COMPUTER_USE_ROOT:process.env.AGLIT_DEV_COMPUTER_USE_ROOT,AGLIT_DEV_SOURCE_ROOT:path.resolve(__dirname,'../..')} : {}) }
    : { ...baseEnv, ...monorepoEnv, ...process.env };

  if (env.AGLIT_DESKTOP_ENVIRONMENT) {
    if (mode !== 'production' || command !== 'build') throw new Error('Scoped Desktop renderer requires a production build');
    Object.assign(env, require('./shared/desktop-environment.cjs').rendererEnvironment(env.AGLIT_DESKTOP_ENVIRONMENT));
  }

  // Use bundled env vars for production builds. Local dev runtime is served over HTTP,
  // so root-relative asset URLs are correct there; packaged Electron still needs
  // relative paths for file/asar delivery.
  const isBundledBuild = mode === 'production';
  const isLocalDevBuild = env.AGLIT_LOCAL_DEV_BUILD === '1' || env.NODE_ENV === 'development';
  const jsxRuntimeNodeEnv = command === 'serve' ? 'development' : 'production';
  // .env.development still records the packaged generation ports (49217/49218).
  // Local Vite must not proxy the renderer at that generation or it stalls production.
  const packagedRuntimePorts = new Set(['49117', '49118', '49119', '49217', '49218']);
  const configuredServerPort = env.SERVER_PORT || '49117';
  const serverPort = sourceHostUi ? '49117' :
    isLocalDevBuild && packagedRuntimePorts.has(configuredServerPort)
      ? env.AGLIT_DEV_SERVER_PORT || '55217'
      : configuredServerPort;
  const loopbackHost = env.VITE_LOOPBACK_HOST || '127.0.0.1';
  const configuredApiBaseUrl = env.VITE_API_BASE_URL || '';
  let configuredApiPort = '';
  try {
    configuredApiPort = configuredApiBaseUrl ? new URL(configuredApiBaseUrl).port : '';
  } catch {
    configuredApiPort = '';
  }
  const apiBaseUrl =
    isLocalDevBuild && (!configuredApiBaseUrl || packagedRuntimePorts.has(configuredApiPort))
      ? `http://${loopbackHost}:${serverPort}`
      : configuredApiBaseUrl || `http://${loopbackHost}:${serverPort}`;
  // Shared data requires the signed worker boundary even when only Vite was launched.
  const usePublicApiDev =
    env.AGLIT_DEV_WITH_PUBLIC_API === '1' ||
    (command === 'serve' && shouldUsePackagedDataOwner(env));
  const localPublicApiTarget =
    env.AGLIT_LOCAL_PUBLIC_API_ORIGIN ||
    (usePublicApiDev
      ? `http://${loopbackHost}:${env.AGLIT_LOCAL_PUBLIC_API_PORT || env.PUBLIC_API_PORT || '8787'}`
      : apiBaseUrl);
  const publicApiTarget = isLocalDevBuild
    ? localPublicApiTarget
    : env.VITE_PUBLIC_API_BASE_URL ||
      (isBundledBuild ? DEFAULT_PRODUCTION_PUBLIC_API_BASE_URL : localPublicApiTarget);
  const desktopHost = env.VITE_DESKTOP_APP_HOST || '127.0.0.1';
  const worktreeViteConfig = resolveViteWorktreeConfig(
    __dirname,
    'desktop',
    env,
    !isLocalDevBuild && isBundledBuild ? 5274 : 5174
  );
  const desktopPort = worktreeViteConfig.server.port;
  const localRemoteAccessOrigin =
    command === 'serve'
      ? resolveDevRemoteAccessOrigin(env)
      : new URL(
          env.AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN ||
            `http://${loopbackHost}:${isBundledBuild ? '49118' : '49218'}`
        ).origin;
  const remoteAccessProxyTarget = usePublicApiDev ? localPublicApiTarget : localRemoteAccessOrigin;
  // Gzip-size reporting recompresses every emitted asset and does not affect
  // the bundle. Keep it opt-in for this large desktop build so routine deploys
  // do not pay that CPU cost.
  const reportCompressedSize = isEnabledFlag(env.AGLIT_VITE_REPORT_COMPRESSED_SIZE);
  // Production outputs must not inherit a local fast-build opt-out.
  const minifyBuild = mode === 'production';
  const obfuscate = command === 'build' && mode === 'production' && process.env.AGLIT_BUILD_OBFUSCATE_FIRST_PARTY === '1';
  if (obfuscate && !minifyBuild) throw new Error('First-party obfuscation requires the minified renderer build');
  const mainEntryOnly = isEnabledFlag(env.AGLIT_VITE_MAIN_ENTRY_ONLY);
  // Reuse Vite's dependency cache by default. Forcing optimization on every
  // launch is especially expensive in the managed VM and should be an
  // explicit recovery/debug action only.
  const forceOptimizeDeps = isEnabledFlag(env.AGLIT_VITE_FORCE_OPTIMIZE_DEPS);
  // The checker builds a second TypeScript program inside the Vite process and
  // can add roughly a gigabyte to local-dev memory in this monorepo. Keep HMR
  // lean by default; developers can opt into the overlay explicitly, while the
  // normal modular type-check commands remain the correctness gate.
  const enableChecker = !sourceHostUi && isEnabledFlag(env.AGLIT_VITE_ENABLE_CHECKER);
  const configuredBuildOutDir = String(env.AGLIT_VITE_BUILD_OUT_DIR || '').trim();
  const buildOutDir = configuredBuildOutDir
    ? path.resolve(configuredBuildOutDir)
    : mode === 'production'
      ? 'dist'
      : 'dist-dev';

  console.log(`📦 Vite config (mode: ${mode}):`);
  console.log(`   API Base URL: ${apiBaseUrl}`);
  console.log(`   Public API URL: ${publicApiTarget}`);
  console.log(`   Server Port: ${serverPort}`);
  console.log(`   Desktop Host: ${desktopHost}`);
  console.log(`   Desktop Port: ${desktopPort}`);
  console.log(`   Local Remote Access Origin: ${localRemoteAccessOrigin}`);
  if (command === 'build') {
    console.log(`   Build Output: ${buildOutDir}`);
  }

  const withOriginalHostHeaders = (options: ProxyOptions): ProxyOptions => ({
    ...options,
    configure(proxy) {
      proxy.on('proxyReq', (proxyReq, req) => {
        const requestHost = typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
        if (!requestHost) {
          return;
        }
        proxyReq.setHeader('x-forwarded-host', requestHost);
        proxyReq.setHeader('x-original-host', requestHost);
        // Wrangler remote preview rewrites the request URL/Host before the worker runs and can
        // make a localhost request indistinguishable from its preview hostname. This explicit
        // development-only marker lets the development worker select DEV_REMOTE_ACCESS_ORIGIN
        // while production workers continue to ignore it and use the device alias registry.
        proxyReq.setHeader('x-aglit-local-dev-surface', '1');
      });

      options.configure?.(proxy, options);
    },
  });

  return {
    ...worktreeViteConfig,
    ...(sourceHostUi ? { envDir: false as const, envPrefix: [] } : {}),
    logLevel: 'warn', // Only show warnings and errors, hide transformation logs
    clearScreen: false, // Don't clear console on rebuild - preserve logs
    // Bundled DEV assets use the production JSX transform while the runtime
    // stays in development mode; JSX self metadata must not reference CJS exports.
    ...(command === 'build' ? { oxc: { jsx: { development: false } } } : {}),
    plugins: [mobileFolderSyncPlugin(), ...(operatorEnvPlugin ? [operatorEnvPlugin] : []),
      ...(obfuscate ? [firstPartyObfuscation(__dirname, [path.resolve(__dirname, 'src'), path.resolve(__dirname, '../runtime-ui/src')])] : []),
      ...(command === 'serve'
        ? [runtimeTypesDependencyRefresh(), rewriteViteClientHmrForPublicHttpsOrigin(), ...(sourceHostUi || env.AGLIT_DEV_COMPUTER_USE_ROOT ? [] : [localSdkToolExecutionBridge()])]
        : []),
      // Excalidraw embeds its hosted-app Firebase configuration in the library.
      // Aglit does not use that service; omit its default from browser assets.
      {
        name: 'aglit-remove-excalidraw-hosted-firebase-config',
        enforce: 'pre',
        transform(code, id) {
          if (!id.replace(/\\/g, '/').includes('/@excalidraw/excalidraw/')) return null;
          const cleaned = code.replace(
            /VITE_APP_FIREBASE_CONFIG\s*:\s*'[^']*'/g,
            "VITE_APP_FIREBASE_CONFIG:'{}'"
          );
          return cleaned === code ? null : { code: cleaned, map: null };
        },
      },
      ...(sourceHostUi ? [customerHostReactRefreshRuntime(), customerHostHmrObservation(), {
        name: 'aglit-host-source-dependency-roots',
        // Reuse exactly the ordinary roots even with older installed adapters.
        configResolved(config) { config.server.fs.allow = customerHostSourceRoots.map(root => root.replace(/\\/g, '/')); config.server.fs.strict = true; },
      } satisfies Plugin] : []),
      react(),
      // Type-check in dev mode only (vite-plugin-checker is ESM-only, breaks prod builds)
      // Production builds should run tsc separately for type checking
      ...(mode === 'development' && command === 'serve' && enableChecker
        ? [
            // Dynamic import to avoid ESM/CJS issues in prod build
            (await import('vite-plugin-checker')).default({
              typescript: true,
              overlay: {
                initialIsOpen: false,
                position: 'bl',
                badgeStyle:
                  'background-color: #ef4444; color: white; cursor: pointer; z-index: 2147483648;',
                panelStyle: 'pointer-events: auto; z-index: 2147483648;',
              },
            }),
          ]
        : []),
    ],
    // Define environment variables that will be injected into the frontend
    define: {
      ...(sourceHostUi ? {
        'import.meta.env.VITE_SHOW_WEBRTC_CONNECTION_DETAILS': JSON.stringify(
          process.env.VITE_SHOW_WEBRTC_CONNECTION_DETAILS === '1' ? '1' : ''),
      } : {}),
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify(apiBaseUrl),
      'import.meta.env.VITE_API_PORT': JSON.stringify(serverPort),
      'import.meta.env.VITE_PUBLIC_API_BASE_URL': JSON.stringify(publicApiTarget),
      __AGLIT_SUBDOMAIN_PROXY_PORT__: JSON.stringify(sourceHostUi ? '' : process.env.VITE_SUBDOMAIN_PROXY_PORT || ''),
    },
    server: {
      host: desktopHost,
      port: desktopPort,
      strictPort: true,
      // Readiness evidence only; this never authorizes a native operation or
      // permits terminating a service discovered on this port.
      headers: env.AGLIT_DEV_COMPUTER_USE_ROOT ? {
        'X-Aglit-Dev-API-Origin': `http://${loopbackHost}:${serverPort}`,
        'X-Aglit-Dev-Remote-Origin': localRemoteAccessOrigin,
      } : undefined,
      allowedHosts: true,
      open: false, // Prevent auto-opening browser since we use Electron
      // Prepare the first screen while the server starts, instead of holding
      // the browser's connection slots during dependency discovery.
      warmup: { clientFiles: ['./src/main.tsx', '../runtime-ui/src/App.tsx'] },
      hmr: {
        overlay: true,
        path: LOCAL_DESKTOP_VITE_HMR_PATH,
      },
      watch: {
        // Native notifications avoid continuously statting every source file on Windows.
        // Explicit polling remains available for filesystems without reliable notifications.
        usePolling: env.AGLIT_VITE_USE_POLLING === '1',
        interval: 1000,
        binaryInterval: 1000,
        ignored: [
          '**/__tests__/**',
          '**/*.test.*',
          '**/*.spec.*',
          '**/tests/**',
          // Ignore types package dist folder to prevent full reloads on build
          // (we resolve to source via aliases, so dist changes are irrelevant)
          '**/packages/types/dist/**',
          // Electron/API bundles are not renderer inputs. Their large atomic rebuilds
          // otherwise trigger Vite file work while the backend is being replaced.
          '**/dist-electron/**',
          '**/dist-dev-electron/**',
          // Local Electron packaging writes large caches unrelated to renderer HMR.
          '**/packages/desktop-app/.cache/**',
          '**/packages/desktop-app/api/dist/**',
          '**/packages/desktop-app/cli/dist/**',
          '**/.deploy-state/**',
          '**/.deploy-locks/**',
          '**/.deploy-logs/**',
          '**/release/**',
          '**/packages/public-api/remote-access-dist/**',
          '**/.wrangler/**',
          '**/*.app/**',
          '**/*.tvm',
          '**/*.tvm.part',
          '**/*.tvm.chunk',
          '**/*.zip.parts/**',
        ],
      },
      fs: {
        // Allow serving files from workspace packages (for shared-ui HMR)
        allow: customerHostSourceRoots,
      },
      proxy: sourceHostUi ? {} : {
        '/api': {
          target: `http://${loopbackHost}:${serverPort}`,
          changeOrigin: true,
          secure: false,
          bypass(req) {
            const url = req.url || '';
            // Source under packages/desktop-app/api/src is a module, not an API call.
            if (url === '/api/src' || url.startsWith('/api/src/') || url.startsWith('/api/src?')) {
              return url;
            }
          },
        },
        '/system': {
          target: `http://${loopbackHost}:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/mcp': {
          target: `http://${loopbackHost}:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/agents': {
          target: `http://${loopbackHost}:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/domains': {
          target: `http://${loopbackHost}:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/session-assets': {
          target: `http://${loopbackHost}:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/public': {
          target: `http://${loopbackHost}:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/user': {
          target: `http://${loopbackHost}:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/session-live-streams': {
          target: `http://${loopbackHost}:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/provider-invocations': {
          target: `http://${loopbackHost}:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/oauth': {
          target: `http://${loopbackHost}:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/auth': withOriginalHostHeaders({
          target: localPublicApiTarget,
          changeOrigin: true,
          secure: false,
        }),
        '/terminal': {
          target: `http://${loopbackHost}:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/voice': {
          target: `http://${loopbackHost}:${serverPort}`,
          changeOrigin: true,
          secure: false,
          ws: true, // Enable WebSocket proxying
        },
        '/chats': {
          bypass: devChatDocumentRequest,
          target: `http://${loopbackHost}:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/remote-access/api': withOriginalHostHeaders({
          // Production routes every scoped remote request through Public API so it can attach
          // the signed worker identity before reaching the device. Local public-API dev must use
          // the identical boundary; proxying straight to the device produces a guaranteed 401.
          target: remoteAccessProxyTarget,
          changeOrigin: true,
          secure: false,
          ws: true,
        }),
        '/remote-access/assets': withOriginalHostHeaders({
          target: remoteAccessProxyTarget,
          changeOrigin: true,
          secure: false,
        }),
        '/remote-desktop-host': {
          target: localRemoteAccessOrigin,
          changeOrigin: true,
          secure: false,
          ws: true,
        },
      },
    },
    build: {
      // Use separate output folders for dev vs prod to prevent conflicts
      // Dev watch mode uses dist-dev/, production builds use dist/ unless a deploy provides an
      // isolated staging directory. Keeping deploy output outside this live checkout prevents
      // Vite/nodemon/Wrangler from reacting to thousands of transient build files.
      outDir: buildOutDir,
      sourcemap: false, // Disable for faster builds
      minify: minifyBuild ? 'oxc' : false, // Always minify production output
      target: 'esnext',
      // Older Android System WebViews cannot parse minified Media Queries 4 range syntax.
      cssTarget: 'chrome90',
      rolldownOptions: {
        // Multiple entry points for main app and overlay windows
        input: mainEntryOnly
          ? {
              main: path.resolve(__dirname, 'index.html'),
              'preview-capture': path.resolve(__dirname, 'preview-capture.html'),
            }
          : {
              main: path.resolve(__dirname, 'index.html'),
              'preview-capture': path.resolve(__dirname, 'preview-capture.html'),
              'screen-overlay': path.resolve(__dirname, 'screen-overlay.html'),
            },
        output: {
          // Obfuscate output file names
          chunkFileNames: mode === 'production' ? 'assets/[hash].js' : 'assets/[name]-[hash].js',
          entryFileNames: mode === 'production' ? 'assets/[hash].js' : 'assets/[name]-[hash].js',
          assetFileNames:
            mode === 'production' ? 'assets/[hash].[ext]' : 'assets/[name]-[hash].[ext]',
        },
      },
      // Opt in to reporting only; this does not change or compress emitted assets.
      reportCompressedSize,
      chunkSizeWarningLimit: 1000,
    },
    // Keep chunk-to-chunk and chunk-to-asset URLs relative to the serving
    // script. The desktop bundle is served both at `/` locally and beneath
    // `/remote-access/` through the public device proxy; an absolute `/`
    // base makes Vite's dynamic CSS preload helper request `/assets/...`
    // from console.aglit.ai instead of `/remote-access/assets/...`.
    base: './',
    resolve: {
      dedupe: ['react', 'react-dom'],
      // Prefer TypeScript source files over compiled JS for workspace packages
      extensions: ['.mts', '.ts', '.tsx', '.mjs', '.js', '.jsx', '.json'],
      alias: {
        react: reactPath,
        'react-dom': reactDomPath,
        // Workspace uses hoisted node_modules; pin these to root to avoid false missing-path errors.
        'highlight.js': highlightJsPath,
        // Workspace packages - resolve to source for HMR
        '@aglit-ai/runtime-api/provider/teams': path.resolve(__dirname, '../runtime-api/provider/teams.cjs'),
        '@aglit-ai/runtime-api/provider/codex-voice': path.resolve(__dirname, '../runtime-api/provider/codex-voice.cjs'),
        '@aglit-ai/crypto': path.resolve(__dirname, '../crypto/src'),
        '@aglit-ai/shared-ui': path.resolve(__dirname, '../shared-ui/src/index.ts'),
        '@aglit-ai/public-api-client/browser-remote-session-client': path.resolve(
          __dirname,
          '../public-api-client/src/browser-remote-session-client.ts'
        ),
        '@aglit-ai/public-api-client/mobile-remote-session-client': path.resolve(
          __dirname,
          '../public-api-client/src/mobile-remote-session-client.ts'
        ),
        '@aglit-ai/public-api-client/browser-remote-session-manager': path.resolve(
          __dirname,
          '../public-api-client/src/browser-remote-session-manager.ts'
        ),
        '@aglit-ai/public-api-client/browser-native-bootstrap': path.resolve(
          __dirname,
          '../public-api-client/src/browser-native-bootstrap.ts'
        ),
        '@aglit-ai/public-api-client/browser-device-identity': path.resolve(
          __dirname,
          '../public-api-client/src/browser-device-identity.ts'
        ),
        '@aglit-ai/public-api-client': path.resolve(__dirname, '../public-api-client/src/index.ts'),
        '@aglit-ai/host-setup-shared/desktop-oauth-callback': path.resolve(__dirname, '../host-setup-shared/src/contracts/desktop-oauth-callback.cjs'),
        '@aglit-ai/host-setup-shared/customer-host-store': path.resolve(__dirname, '../host-setup-shared/src/contracts/customer-host-store.cjs'),
        // Types package: resolve subpaths before the main entry.
        '@aglit-ai/types/device-control': path.resolve(__dirname, '../types/src/device-control.ts'),
        '@aglit-ai/types/device-metadata-refresh': path.resolve(
          __dirname,
          '../types/src/device-metadata-refresh.ts'
        ),
        '@aglit-ai/types/pipeline-native-execution': path.resolve(__dirname, '../types/src/pipeline-native-execution.ts'),
        '@aglit-ai/types/device-control': path.resolve(__dirname, '../types/src/device-control.ts'),
        '@aglit-ai/types/generated': path.resolve(__dirname, '../types/src/generated'),
        '@aglit-ai/types/managed-message-hints.json': path.resolve(__dirname, '../types/src/managed-message-hints.json'),
        '@aglit-ai/types': path.resolve(__dirname, '../types/src/index.ts'),
        // Local aliases
        '@/shared': path.resolve(__dirname, 'shared'),
        '@/components': path.resolve(__dirname, '../runtime-ui/src/components'),
        '@/hooks': path.resolve(__dirname, '../runtime-ui/src/hooks'),
        '@/pages': path.resolve(__dirname, '../runtime-ui/src/pages'),
        '@/services': path.resolve(__dirname, '../runtime-ui/src/services'),
        '@/stores': path.resolve(__dirname, '../runtime-ui/src/stores'),
        '@/types': path.resolve(__dirname, '../runtime-ui/src/types'),
        '@': path.resolve(__dirname, '../runtime-ui/src'),
      },
    },
    optimizeDeps: {
      include: ['@aglit-ai/types', 'dayjs', 'mermaid', '@braintree/sanitize-url', '@tanstack/react-query', '@aglit-ai/host-setup-shared/desktop-oauth-callback', '@aglit-ai/host-setup-shared/customer-host-store', '@aglit-ai/runtime-api/provider/codex-voice', '@aglit-ai/runtime-api/provider/conversation-history', '@aglit-ai/runtime-api/provider/employee-profiles', '@aglit-ai/runtime-api/provider/teams', 'highlight.js/lib/common', 'electron-log/renderer', '@xterm/xterm', '@xterm/addon-fit', '@xterm/addon-unicode11'],
      // Exclude workspace packages from pre-bundling to enable HMR
      exclude: [
        'electron',
        '@aglit-ai/shared-ui',
        '@aglit-ai/crypto',
        '@aglit-ai/public-api-client',
      ],
      // Forced pre-bundling is CPU/memory heavy; enable only when explicitly requested.
      force: forceOptimizeDeps,
      rolldownOptions: {
        transform: {
          target: 'esnext',
          define: {
            'process.env.NODE_ENV': JSON.stringify(jsxRuntimeNodeEnv),
            // Bump only when the optimized-dependency cache contract changes. This revision
            // invalidates dependency URLs cached before app.localhost stopped forwarding Vite's
            // immutable headers, so existing local Chrome profiles recover without manual cleanup.
            __AGLIT_VITE_DEP_CACHE_SCHEMA__: JSON.stringify('app-localhost-no-immutable-v1'),
            __AGLIT_RUNTIME_TYPES_SOURCE_SHA256__: JSON.stringify(runtimeTypesSourceHash()),
            // Workspace CommonJS source changes must also change immutable dependency URLs.
            __AGLIT_TEAM_ENROLLMENT_SOURCE_SHA256__: JSON.stringify(createHash('sha256')
              .update(fs.readFileSync(path.resolve(__dirname, '../runtime-api/provider/teams.cjs'))).digest('hex')),
          },
        },
      },
    },
  };
});
