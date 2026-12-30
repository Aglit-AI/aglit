#!/usr/bin/env node
'use strict';
// Local Worker execution with its own storage and signing keys. This adapter
// has no deployment path and never loads the operator's production environment.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {execFile, spawn} = require('node:child_process');
const {promisify} = require('node:util');
const {parse} = require('smol-toml');
const runFile = promisify(execFile);

/** The meaningful lines of a Worker's stderr: drop blank lines, banners and issue-report links. */
function backendFailureSummary(text) {
  return text.split('\n').map(line => line.trim())
    .filter(line => line && !line.startsWith('Looks like a bug?') && !line.startsWith('! Orange ignores'))
    .join(' ').slice(-400);
}

/**
 * The one worker version this Dev store uses. The engine never forgets a version it has
 * seen and walks all of them on every worker renewal, so a new number per reload made an
 * idle engine slower every day. Chosen once from the clock, above every earlier version,
 * because the engine gives actors only to the newest live version.
 */
function devWorkerVersion(state) {
  const file = path.join(state, 'worker-version.json');
  try {
    const {version} = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Number.isSafeInteger(version) && version > 0) return version;
    throw Error('The private Dev worker version file is invalid: ' + file);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const version = Math.floor(Date.now() / 1000);
  fs.writeFileSync(file, JSON.stringify({version}) + '\n', {flag: 'wx', mode: 0o600});
  return version;
}

async function start() {
  const root = path.resolve(__dirname, '../..');
  const {privateDevOrigins, privateDevHealthHeaders} = require('./private-dev-origins.cjs');
  const origins = privateDevOrigins();
  const account = require('./private-dev-account-config.cjs').loadPrivateDevAccountConfig({optional: true});
  const state = path.join(os.homedir(), '.aglit-ai/development/private-dev-api');
  fs.mkdirSync(state, {recursive: true, mode: 0o700});
  if (fs.realpathSync(state) !== state) throw Error('Canonical private development state required');
  fs.chmodSync(state, 0o700);
  const envFile = path.join(state, '.dev.vars');
  if (!fs.existsSync(envFile)) {
    const pair = crypto.generateKeyPairSync('rsa', {modulusLength: 2048, publicKeyEncoding: {type: 'spki', format: 'der'}, privateKeyEncoding: {type: 'pkcs8', format: 'der'}});
    const secrets = {SESSION_HMAC_SECRET: crypto.randomBytes(32).toString('base64url'), AGLIT_EMAIL_LOGIN_SIGNING_KEY: crypto.randomBytes(32).toString('base64url'), AGLIT_REMOTE_WORKER_IDENTITY_PRIVATE_KEY: pair.privateKey.toString('base64'), AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY: pair.publicKey.toString('base64')};
    fs.writeFileSync(envFile, Object.entries(secrets).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n', {flag: 'wx', mode: 0o600});
  }
  const stat = fs.lstatSync(envFile);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o077) throw Error('Private development signing keys required');
  const packageRoot = path.join(root, 'packages/public-api');
  // The package's normal compile paths resolve generated types from dist.
  // Private Dev must consume the authored schema output while it is changing.
  // Wrangler watches its project directory. Keep the frequently changing KV,
  // D1 and transport files outside it while retaining the existing storage.
  const project = path.join(state, 'worker-project');
  fs.mkdirSync(project, {recursive: true, mode: 0o700});
  if (fs.realpathSync(project) !== project) throw Error('Canonical private Dev worker project required');
  const tsconfigFile = path.join(project, 'tsconfig.json');
  const packageTsconfig = JSON.parse(fs.readFileSync(path.join(packageRoot, 'tsconfig.json'), 'utf8'));
  fs.writeFileSync(tsconfigFile, JSON.stringify({
    extends: path.join(packageRoot, 'tsconfig.json'),
    compilerOptions: {
      baseUrl: packageRoot,
      paths: {...packageTsconfig.compilerOptions.paths,
        '@aglit-ai/types/generated/*': [path.join(root, 'packages/types/src/generated/*')]},
    },
  }, null, 2), {mode: 0o600});
  const original = parse(fs.readFileSync(path.join(packageRoot, 'wrangler.toml'), 'utf8'));
  const development = parse(fs.readFileSync(path.join(packageRoot, 'wrangler.public-api.dev.toml'), 'utf8'));
  const httpConfig = original.vars.PUBLIC_API_HTTP_CONFIG ?? original.vars;
  const config = {
    name: 'aglit-private-development-api',
    tsconfig: path.basename(tsconfigFile),
    // Wrangler watches the loaded API source graph and reloads this local Worker.
    // Signing keys, accounts and storage remain in the original private state.
    // Dev includes the team features in ee/, like Staging and Production.
    main: path.join(root, 'ee/packages/team-api/src/public-api-worker.ts'),
    no_bundle: false,
    find_additional_modules: false,
    compatibility_date: original.compatibility_date,
    compatibility_flags: original.compatibility_flags,
    // Follow authored shared types instead of the dist tree rewritten by native
    // preparation. Keep subpath aliases explicit because esbuild aliases prefixes.
    alias: {
      ...Object.fromEntries([
        ['@aglit-ai/types', 'index.ts'],
        ['@aglit-ai/types/generated', 'generated'],
        ['@aglit-ai/types/schema', '../schema'],
        ...['tool-types', 'employee-task-delegation', 'device-registration',
          'device-metadata-refresh', 'task-email-template', 'pipeline-native-execution',
          'device-control'].map(name => ['@aglit-ai/types/' + name, name + '.ts']),
      ].map(([specifier, relative]) => [specifier, path.join(root, 'packages/types/src', relative)])),
      '@aglit-ai/shared-ui/management': path.join(root, 'packages/shared-ui/src/management/index.ts'),
    },
    assets: {...original.assets, directory: path.join(packageRoot, 'remote-access-dev-dist')},
    kv_namespaces: original.kv_namespaces.map(({binding}) => ({binding, id: crypto.createHash('md5').update('aglit-private-development:' + binding).digest('hex'), remote: false})),
    r2_buckets: (original.r2_buckets || []).map(({binding}) => ({binding, bucket_name: 'aglit-private-dev-' + binding.toLowerCase().replaceAll('_', '-'), remote: false})),
    // Local Dev uses its authored class set, independently of production pilots.
    durable_objects: development.durable_objects,
    d1_databases: [{
      binding: 'SESSION_AUTHORITY',
      database_name: 'aglit-private-dev-sessions',
      database_id: 'b9cd39db-b58f-4e3f-bd36-b79d179a0d93',
      migrations_dir: path.join(packageRoot, 'migrations/session-authority'),
      remote: false,
    }],
    migrations: development.migrations,
    vars: {
      ENVIRONMENT: 'development', LOG_LEVEL: 'warn', DOMAIN_NAME: origins.domainRoot,
      AGLIT_APP_ORIGIN: origins.appOrigin,
      REMOTE_DEMO_DOMAIN_ROOT: 'aglit.app',
      AGLIT_DEVICE_API_ORIGIN: 'https://{deviceId}-api.aglit.app',
      AGLIT_DEV_WITH_PUBLIC_API: '1',
      DEV_APP_HOST: origins.appHost,
      // The normal Vite watch build serves remote UI; source Desktop retains HMR.
      DEV_VITE_SERVER_URL: 'http://127.0.0.1:58885/remote-access',
      DEV_ALLOWED_ORIGINS: origins.allowedOrigins.join(','),
      // Local execution uses direct fetch to the configured loopback runtime.
      AGLIT_DEVICE_TRANSPORT: 'public',
      AGLIT_PRIVATE_DEVICE_PORTS: {},
      DEV_REMOTE_ACCESS_ORIGIN: 'http://127.0.0.1:58818',
      DEV_REMOTE_ACCESS_DEVICE_ID: process.env.DEV_REMOTE_ACCESS_DEVICE_ID || '',
      APPLE_BUNDLE_ID: 'ai.aglit.mobile.dev',
      GOOGLE_LOGIN_CLIENT_ID: httpConfig.GOOGLE_LOGIN_CLIENT_ID,
      GOOGLE_LOGIN_IOS_CLIENT_ID: httpConfig.GOOGLE_LOGIN_IOS_CLIENT_ID,
      GOOGLE_LOGIN_ANDROID_CLIENT_ID: httpConfig.GOOGLE_LOGIN_ANDROID_CLIENT_ID,
    },
    dev: {host: origins.appHost},
  };
  const configFile = path.join(project, 'wrangler.json');
  const previousFile = fs.existsSync(configFile) ? configFile : path.join(state, 'wrangler.json');
  if (fs.existsSync(previousFile)) {
    const previous = JSON.parse(fs.readFileSync(previousFile, 'utf8'));
    if (previous.name !== config.name || !['https://console.aglit.app', 'https://dev.aglit.ai'].includes(previous.vars?.AGLIT_APP_ORIGIN)) throw Error('Original private Dev configuration required');
    for (const key of ['DEV_REMOTE_ACCESS_DEVICE_ID', 'AGLIT_PRIVATE_DEVICE_PORTS', 'AGLIT_DEV_TAILSCALE_ORIGINS']) {
      if (Object.hasOwn(previous.vars, key)) config.vars[key] = previous.vars[key];
    }
  }
  const oldRoutes = config.vars.AGLIT_DEV_TAILSCALE_ORIGINS || {};
  const domains = new Set(Object.values(oldRoutes).map(route => new URL(route).hostname.split('.').slice(1).join('.')));
  let tailnet = process.env.AGLIT_TAILSCALE_DOMAIN ?? (domains.size === 1 ? [...domains][0] : undefined);
  if (tailnet === undefined) {
    const {readTailscaleHost} = require('../../packages/desktop-app/shared/tailscale-private-transport.cjs');
    const host = await readTailscaleHost().catch(() => null);
    if (host) tailnet = host.slice(host.indexOf('.') + 1);
  }
  if (tailnet !== undefined) {
    if (!/^[a-z0-9-]+\.ts\.net$/.test(tailnet)) throw Error('Invalid AGLIT_TAILSCALE_DOMAIN');
    config.vars.AGLIT_DEVICE_TRANSPORT_PROVIDER = 'tailscale';
    config.vars.AGLIT_TAILSCALE_DOMAIN = tailnet;
  }
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2), {mode: 0o600});
  const originalEnv = fs.readFileSync(envFile, 'utf8');
  const settings = require('dotenv').parse(originalEnv);
  const hasSender = settings.GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL &&
    (settings.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_JSON ||
      settings.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL && settings.GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY);
  let email, apns, workerEnvFile = envFile;
  const runtimeEnvFiles = new Set();
  if (!hasSender && !(settings.AGLIT_DEV_GMAIL_SEND_URL && settings.AGLIT_DEV_GMAIL_SEND_TOKEN)) {
    try { email = await require('./private-dev-email.cjs').startPrivateDevEmail(); }
    catch { console.error('Real development email is unavailable. Email sign-in returns unavailable; existing authenticated sessions remain usable.'); }
    if (email) try {
      // Preserve the operator's signing keys/settings. Only a per-session local
      // transport token is added; production credentials remain in Cloudflare.
      const privateEnvDirectory = path.join(state, 'runtime-email');
      fs.mkdirSync(privateEnvDirectory, {recursive: true, mode: 0o700});
      const directoryStat = fs.lstatSync(privateEnvDirectory);
      if (fs.realpathSync(privateEnvDirectory) !== privateEnvDirectory || directoryStat.uid !== process.getuid() || directoryStat.mode & 0o077) {
        throw Error('Private runtime email settings required');
      }
      if (settings.GOOGLE_GMAIL_SEND_FROM_EMAIL && settings.GOOGLE_GMAIL_SEND_FROM_EMAIL !== email.sender) {
        throw Error('Local public sender differs from the configured email service');
      }
      workerEnvFile = path.join(privateEnvDirectory, '.dev.vars');
      const extra = {AGLIT_DEV_GMAIL_SEND_URL: email.url, AGLIT_DEV_GMAIL_SEND_TOKEN: email.token,
        ...(!settings.GOOGLE_GMAIL_SEND_FROM_EMAIL ? {GOOGLE_GMAIL_SEND_FROM_EMAIL: email.sender} : {})};
      require('./private-dev-email.cjs').writePrivateFile(workerEnvFile, originalEnv + '\n' + Object.entries(extra)
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n');
      runtimeEnvFiles.add(workerEnvFile);
      console.log('Real development email ready; lifecycle is owned by the local Public API');
    } catch (error) {
      await email.stop(); throw error;
    }
  }
  if (account) try {
    // Env-file bindings are hidden by Wrangler; never put client secrets in vars.
    const directory = path.join(state, 'runtime-account');
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    const entry = fs.lstatSync(directory);
    if (fs.realpathSync(directory) !== directory || !entry.isDirectory() || entry.uid !== process.getuid() || entry.mode & 0o077) throw Error('Private runtime account settings required');
    const base = fs.readFileSync(workerEnvFile, 'utf8');
    workerEnvFile = path.join(directory, '.dev.vars');
    const accountBinding = JSON.stringify(account).replaceAll("'", "\\u0027");
    require('./private-dev-email.cjs').writePrivateFile(workerEnvFile, base + "\nAGLIT_PRIVATE_DEV_ACCOUNT_CONFIG='" + accountBinding + "'\n");
    runtimeEnvFiles.add(workerEnvFile);
  } catch (error) {
    await email?.stop();
    for (const file of runtimeEnvFiles) fs.rmSync(file, {force: true});
    throw error;
  }
  if (settings.APNS_KEY && settings.APNS_USE_SANDBOX === 'true') {
    apns = await require('../../packages/public-api/src/server/apns-http2.cjs').startApnsBridge({
      sandbox: true, bundleId: config.vars.APPLE_BUNDLE_ID, allowDevDistribution: true,
    });
    const directory = path.join(state, 'runtime-push');
    fs.mkdirSync(directory, {recursive: true, mode: 0o700});
    const pushDirectory = fs.lstatSync(directory);
    if (fs.realpathSync(directory) !== directory || !pushDirectory.isDirectory() ||
        pushDirectory.uid !== process.getuid() || pushDirectory.mode & 0o077) {
      await apns.stop();
      throw Error('Private runtime push settings required');
    }
    const base = fs.readFileSync(workerEnvFile, 'utf8');
    workerEnvFile = path.join(directory, '.dev.vars');
    require('./private-dev-email.cjs').writePrivateFile(workerEnvFile, base + '\n' +
      Object.entries({AGLIT_DEV_APNS_URL: apns.url, AGLIT_DEV_APNS_TOKEN: apns.token})
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n');
    runtimeEnvFiles.add(workerEnvFile);
  }
  const { cli, engine: engineBinary } = require('./open-orange-tools.cjs').openOrangeTools();
  const { startEngine } = require('../../packages/cli/src/server-engine.cjs');
  const engineDirectory = path.join(state, 'open-orange-engine');
  if (fs.existsSync(path.join(state, 'storage/v3')) && !fs.existsSync(path.join(engineDirectory, 'dev-import.json'))) {
    throw Error('Migrate the existing private Dev store before starting OpenOrange');
  }
  let engine;
  // Dev's store registers its first runner while the engine's caches are cold; the
  // default 5 s command deadline refused it on every start and crash-looped Dev.
  // Use the engine's RAM-scaled cache. The Dev store has grown beyond 1 GiB.
  // A fixed 256 MiB cache repeatedly evicted blocks during cold registration.
  // Each worker renewal walks every worker version this store has ever seen (see
  // devWorkerVersion), so renew every 5 s; two may be missed before the 15 s expiry.
  try {
    engine = await startEngine({ directory: engineDirectory, engineBinary, commandTimeoutMs: 30000,
      nodePingIntervalMs: 5000 });
  }
  catch (error) {
    await apns?.stop();
    await email?.stop();
    for (const file of runtimeEnvFiles) fs.rmSync(file, {force: true});
    throw error;
  }
  // The migration runner registers with the same engine as the API. Keep
  // both on one stable version across startup retries and source reloads.
  const engineEnv = {
    RIVET_NODE_VERSION: String(devWorkerVersion(state)),
    PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH,
    HOME: project, DO_NOT_TRACK: '1',
    RIVET_ENDPOINT: engine.localEndpoint, RIVET_TOKEN: fs.readFileSync(engine.tokenFile, 'utf8').trim(),
    RIVET_NAMESPACE: 'default', RIVET_POOL: 'default',
  };
  const orangeConfig = path.join(project, 'open-orange.json');
  const runtimeConfig = { ...config, vars: { ...config.vars, ...require('dotenv').parse(fs.readFileSync(workerEnvFile)) },
    kv_namespaces: config.kv_namespaces.map(({binding}) => ({binding, id: binding})),
    r2_buckets: config.r2_buckets.map(({binding}) => ({binding, bucket_name: binding.toLowerCase().replaceAll('_', '-')})),
  };
  fs.writeFileSync(orangeConfig, JSON.stringify(runtimeConfig), {mode: 0o600});
  runtimeEnvFiles.add(orangeConfig);
  // Blue-green Worker. This launcher owns public port 58887 and never closes it
  // during a reload; each Worker backend serves on its own loopback port. KV, D1
  // and Durable Object state lives only in the single Rivet engine above (which
  // holds its store lock), so every object keeps exactly one owner. A source change
  // starts and health-checks a replacement before new traffic flips; the old backend
  // then stops, which moves its actors to the replacement, and its streams reconnect
  // once through this port.
  // Auth, device keys and E2E checks are untouched: requests pass through as TCP.
  const publicPort = Number(process.env.AGLIT_PRIVATE_DEV_API_PORT ?? 58887);
  if (!Number.isInteger(publicPort) || publicPort < 1024 || publicPort > 65535) {
    throw Error('Private Dev API requires an unprivileged loopback port');
  }
  const net = require('node:net');
  const {createInterface} = require('node:readline');
  const {setTimeout: delay} = require('node:timers/promises');
  const {createPrivateDevApiHealthPolicy, PRIVATE_DEV_API_HEALTH_TIMEOUT_MS} = require('./private-dev-api-health.cjs');
  const {inspectPrivateDevApiSockets} = require('./private-dev-api-socket-budget.cjs');
  const {createPrivateDevApiMemoryBudget, readWorkerFootprints, MEMORY_SAMPLE_INTERVAL_MS} = require('./private-dev-api-memory-budget.cjs');
  const backends = new Set();
  let current, replacing, pending, cleaning, front;
  let shuttingDown = false, stopReason = 'unexpected_exit', exitCode = 1, checkingHealth = false;
  let waiters = [];
  const logHealth = (level, event, fields = {}, backend = current) => console[level]('[dev-api-health] ' + JSON.stringify({
    event, at: new Date().toISOString(), supervisorPid: process.pid, workerPid: backend?.child.pid,
    uptimeMs: backend ? Math.round(performance.now() - backend.startedAt) : undefined, ...fields,
  }));
  const cleanup = () => cleaning ||= (async () => {
    clearInterval(healthTimer); clearTimeout(initialHealthTimer); clearTimeout(sourceTimer);
    if (front?.listening) front.close();
    await watcher?.close();
    await engine.stop();
    await email?.stop();
    await apns?.stop();
    for (const file of runtimeEnvFiles) fs.rmSync(file, {force: true});
  })();
  const stopBackend = (backend, reason, signal = 'SIGTERM', fields = {}) => {
    if (backend.stopping || backend.exited) return;
    backend.stopping = true;
    backend.stopReason = reason;
    logHealth('warn', 'worker_stop_requested', {reason, signal, ...fields}, backend);
    backend.child.kill(signal);
    // OpenOrange's CLI owns an HTTP runner. Long-lived requests can keep the
    // runner draining indefinitely after it closes the listening socket.
    if (process.platform === 'darwin') {
      const deadline = setTimeout(() => {
        try { process.kill(-backend.child.pid, 'SIGKILL'); }
        catch (error) { if (error.code !== 'ESRCH') logHealth('error', 'worker_stop_failed', {errorCode: error.code}, backend); }
      }, 15000);
      deadline.unref();
      backend.child.once('exit', () => clearTimeout(deadline));
    }
  };
  const spawnBackend = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'serve', '-c', orangeConfig, '--ip', '127.0.0.1', '--port', '0'],
      {cwd: project, env: {...engineEnv,
        // Node 22's hook-based context propagation gets expensive with many live actors.
        ...(process.allowedNodeEnvironmentFlags.has('--experimental-async-context-frame')
          ? {NODE_OPTIONS: '--experimental-async-context-frame'} : {})},
        stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform === 'darwin'});
    const backend = {child, port: undefined, startedAt: performance.now(), sockets: new Set(), exited: false, stderrTail: '',
      health: createPrivateDevApiHealthPolicy(), memory: createPrivateDevApiMemoryBudget(), ready: false,
      nextMemorySampleAt: performance.now() + MEMORY_SAMPLE_INTERVAL_MS};
    backends.add(backend);
    // Still logged as before; the tail names why a replacement exited before listening.
    child.stderr.on('data', chunk => {
      process.stderr.write(chunk);
      backend.stderrTail = (backend.stderrTail + chunk.toString('utf8')).slice(-2048);
    });
    const lines = createInterface({input: child.stdout});
    lines.on('line', line => {
      process.stdout.write(line + '\n');
      const match = !backend.port && /^orange serve listening on http:\/\/127\.0\.0\.1:(\d+)/.exec(line);
      if (match) { backend.port = Number(match[1]); resolve(backend); }
    });
    child.once('spawn', () => logHealth('log', 'worker_spawned', {}, backend));
    child.once('error', error => logHealth('error', 'worker_error', {errorName: error.name, errorCode: error.code}, backend));
    child.once('exit', (code, signal) => {
      backend.exited = true;
      backends.delete(backend);
      lines.close();
      for (const socket of backend.sockets) socket.destroy();
      logHealth('log', 'worker_exited', {reason: backend.stopReason ?? stopReason, code, signal}, backend);
      if (!backend.port) reject(Error('Development API backend exited before listening' +
        (backend.stderrTail.trim() ? ': ' + backendFailureSummary(backend.stderrTail) : '')));
      if (shuttingDown) {
        if (!backends.size) void cleanup().finally(() => process.exit(exitCode));
        return;
      }
      if (backend === current) {
        current = undefined;
        if (!replacing) requestReplace('unexpected_exit');
      }
    });
  });
  const probe = async (backend, { liveness = false } = {}) => {
    const suffix = liveness ? '?probe=liveness' : '';
    const response = await fetch(`http://127.0.0.1:${backend.port}/health${suffix}`, {
      headers: privateDevHealthHeaders(origins.appHost, Boolean(account)), signal: AbortSignal.timeout(PRIVATE_DEV_API_HEALTH_TIMEOUT_MS),
    });
    const health = await response.json().catch(() => ({}));
    return {httpStatus: response.status,
      healthy: response.status === 200 && health.status === 'healthy' && health.environment === 'development'};
  };
  const waitHealthy = async backend => {
    const deadline = performance.now() + 10 * 60_000;
    for (;;) {
      if (backend.exited || shuttingDown) throw Error('Backend stopped before it was healthy');
      if ((await probe(backend).catch(() => ({}))).healthy) return;
      if (performance.now() > deadline) throw Error('Backend did not become healthy');
      await delay(1000);
    }
  };
  // A schema sync loads the entire OpenAPI toolchain. Reuse a successful sync
  // only within this supervisor and while both inputs and outputs are unchanged.
  const syncFiles = [
    'packages/types/schema/public-api.openapi.yaml', 'packages/types/schema/pipeline-config.schema.json',
    'scripts/sync/sync-public-api-types.js', 'scripts/sync/sync-pipeline-config-schema.cjs',
    'scripts/sync/run-openapi-typescript.js', 'scripts/sync/types-tooling.cjs', 'pnpm-lock.yaml',
    'packages/types/src/generated/public-api-types.ts', 'packages/public-api-client/src/generated-routes.ts',
    'packages/public-api-client/src/index.ts',
  ];
  const syncStamp = async () => {
    const stamps = await Promise.all(syncFiles.map(async file => {
      const stat = await fs.promises.stat(path.join(root, file), {bigint: true}).catch(() => null);
      return stat && `${stat.ino}:${stat.ctimeNs}:${stat.size}`;
    }));
    return stamps.every(Boolean) ? stamps.join('|') : undefined;
  };
  let lastSync;
  const syncGeneratedTypes = async () => {
    const typesDirectory = path.join(root, 'packages/types');
    const before = await syncStamp();
    if (!before || before !== lastSync) {
      lastSync = undefined;
      try {
        await runFile(process.execPath, [path.join(root, 'scripts/sync/sync-public-api-types.js')],
          {cwd: typesDirectory, encoding: 'utf8', timeout: 60_000});
        // Never cache a moving checkout, including the generator's own writes.
        if (before && before === await syncStamp()) lastSync = before;
      } catch (error) {
        logHealth('error', 'generated_types_sync_failed',
          {errorCode: error.code, errorMessage: String(error.stderr || error.message || '').slice(-200)}, current);
      }
    }
    // The Worker bundle imports the package's dist output, so rebuild it when stale.
    const mtime = file => fs.promises.stat(path.join(typesDirectory, file)).then(stat => stat.mtimeMs, () => 0);
    const [generated, built] = await Promise.all([
      mtime('src/generated/public-api-types.ts'), mtime('dist/generated/public-api-types.js'),
    ]);
    if (built >= generated) return;
    try {
      await runFile(path.join(root, 'node_modules/.bin/tsc'), ['-p', 'tsconfig.json'],
        {cwd: typesDirectory, encoding: 'utf8', timeout: 120_000});
    } catch (error) {
      logHealth('error', 'generated_types_build_failed',
        {errorMessage: String(error.stdout || error.message || '').slice(-200)}, current);
    }
  };
  // Set while no backend serves and the last replacement failed; shown in the 503.
  let lastFailure;
  // Retries of a failed replacement while the previous backend keeps serving.
  const STALE_RETRY_DELAYS_MS = [60_000, 180_000, 600_000];
  let staleRetries = 0, staleRetryTimer;
  // One replacement at a time; edits during a replacement coalesce into one more.
  const requestReplace = reason => {
    pending = reason;
    if (!replacing && !shuttingDown) replacing = runReplacements().finally(() => { replacing = undefined; });
  };
  // Many agents edit this shared checkout, and each replacement builds a fresh
  // ~600 MB worker that runs beside the old one for about a minute. Rebuild for
  // source edits only once edits go quiet, at most every five minutes, and only
  // while the API is in use; an idle API rebuilds when its next request arrives.
  // The old backend keeps serving meanwhile. An edit stream that never pauses
  // still rebuilds after five minutes of staleness.
  const envMs = (name, fallback) => { const v = Number(process.env[name]); return Number.isFinite(v) && v >= 0 ? v : fallback; };
  const SOURCE_QUIET_MS = envMs('AGLIT_DEV_API_SOURCE_QUIET_MS', 20_000);
  // Swarm agents edit shared source continuously; each swap reconnects every
  // engine socket, so cap automatic swaps at one per five minutes.
  const SOURCE_MIN_INTERVAL_MS = envMs('AGLIT_DEV_API_SOURCE_MIN_INTERVAL_MS', 300_000);
  const SOURCE_MAX_STALE_MS = 5 * 60_000, SOURCE_IDLE_MS = 10 * 60_000;
  // On a saturated Agle a single build can take longer than the normal
  // interval. Give storage and sign-in a recovery window after it finishes.
  // Startup, explicit refresh and health-triggered recovery never wait here.
  const overloaded = () => os.loadavg()[0] > 10 * os.availableParallelism();
  let sourceStaleSince, lastSourceChangeAt = 0, lastReplaceAt = 0, lastRequestAt = performance.now(), sourceTimer;
  const scheduleSourceReplace = () => {
    clearTimeout(sourceTimer);
    sourceTimer = undefined;
    if (sourceStaleSince === undefined || shuttingDown) return;
    const now = performance.now();
    if (now - lastRequestAt > SOURCE_IDLE_MS) return;
    const wait = Math.max(0, SOURCE_MIN_INTERVAL_MS - (now - lastReplaceAt),
      Math.min(SOURCE_QUIET_MS - (now - lastSourceChangeAt), SOURCE_MAX_STALE_MS - (now - sourceStaleSince)));
    sourceTimer = setTimeout(() => {
      sourceTimer = undefined;
      const at = performance.now();
      if (at - lastSourceChangeAt < SOURCE_QUIET_MS && at - sourceStaleSince < SOURCE_MAX_STALE_MS) { scheduleSourceReplace(); return; }
      sourceStaleSince = undefined;
      requestReplace('source_changed');
    }, wait);
    sourceTimer.unref();
  };
  const runReplacements = async () => {
    let failures = 0;
    while (pending && !shuttingDown) {
      const reason = pending;
      pending = undefined;
      const previous = current;
      if (previous && reason === 'source_changed' && overloaded() &&
          performance.now() - lastReplaceAt < SOURCE_MIN_INTERVAL_MS) {
        sourceStaleSince ??= performance.now();
        scheduleSourceReplace();
        continue;
      }
      const startedAt = performance.now();
      lastReplaceAt = performance.now();
      logHealth('log', 'replacement_started', {reason}, previous);
      let next;
      try {
        await syncGeneratedTypes();
        next = await spawnBackend();
        await waitHealthy(next);
      } catch (error) {
        if (previous && overloaded()) lastReplaceAt = performance.now();
        if (next && !next.exited) stopBackend(next, 'replacement_failed');
        lastFailure = String(error?.message ?? error).slice(0, 600);
        logHealth('error', 'replacement_failed', {reason, errorMessage: lastFailure}, previous);
        // Keep the previous backend serving; a corrective edit retries. With no
        // backend at all, retry with backoff instead of leaving the port dark.
        if (!current) { pending ??= reason; await delay(Math.min(30_000, 2000 * 2 ** failures++)); }
        // A failure that is not the source (the engine registry timing out under
        // load) would otherwise leave Dev on old code until someone edits the API
        // again. Retry a few times, spaced out, while the old backend serves.
        else if (!pending && staleRetries < STALE_RETRY_DELAYS_MS.length) {
          const retryReason = reason;
          clearTimeout(staleRetryTimer);
          staleRetryTimer = setTimeout(() => {
            staleRetryTimer = undefined;
            requestReplace(retryReason);
          }, STALE_RETRY_DELAYS_MS[staleRetries++]);
          staleRetryTimer.unref();
        }
        continue;
      }
      if (shuttingDown) { stopBackend(next, stopReason); return; }
      current = next;
      if (overloaded()) lastReplaceAt = performance.now();
      next.ready = true;
      failures = 0;
      staleRetries = 0;
      clearTimeout(staleRetryTimer);
      staleRetryTimer = undefined;
      lastFailure = undefined;
      for (const wake of waiters) wake();
      waiters = [];
      logHealth('log', previous ? 'replacement_switched' : 'readiness_ready',
        {reason, previousWorkerPid: previous?.child.pid, switchMs: Math.round(performance.now() - startedAt)}, next);
      // Drain: requests already admitted to the old backend finish before it stops.
      // Under load Dev requests take several seconds, so a fixed 2 s grace cut them off.
      // Idle keep-alive sockets are closed at the 30 s cap.
      if (previous) {
        const drainStarted = Date.now();
        const drain = setInterval(() => {
          if (previous.sockets.size && Date.now() - drainStarted < 30_000) return;
          clearInterval(drain);
          stopBackend(previous, 'replaced', 'SIGTERM', {drainMs: Date.now() - drainStarted, openSockets: previous.sockets.size});
        }, 500);
        drain.unref();
      }
    }
  };
  const unavailable = socket => {
    // The marker stays `starting`: the request never reached a Worker either way.
    const body = lastFailure
      ? 'Aglit Dev API has no working backend. The last replacement failed.\n' +
        'Check the launcher log for details. Fix the source and it restarts by itself.\n'
      : 'Aglit Dev API is starting. Try again shortly.\n';
    socket.resume();
    // Flip contract: this 503 never reached a Worker, so dev clients may retry
    // it, writes included (re-signed). Worker-originated 503s never carry it.
    socket.end('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 3\r\nX-Aglit-Dev-Unavailable: starting\r\n' +
      'Cache-Control: no-store\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\n' +
      'Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
    socket.destroySoon();
  };
  front = net.createServer({pauseOnConnect: true}, async socket => {
    socket.on('error', () => socket.destroy());
    lastRequestAt = performance.now();
    if (sourceStaleSince !== undefined && !sourceTimer) scheduleSourceReplace();
    const backend = current ?? (lastFailure ? undefined : await new Promise(resolve => {
      const wake = () => { clearTimeout(timer); resolve(current); };
      const timer = setTimeout(() => { waiters = waiters.filter(item => item !== wake); resolve(undefined); }, 12_000);
      waiters.push(wake);
    }));
    if (socket.destroyed) return;
    if (!backend || backend.exited) { unavailable(socket); return; }
    backend.sockets.add(socket);
    socket.once('close', () => backend.sockets.delete(socket));
    const upstream = net.connect({host: '127.0.0.1', port: backend.port});
    upstream.on('error', () => socket.destroy());
    socket.once('close', () => upstream.destroy());
    upstream.once('close', () => socket.destroy());
    upstream.once('connect', () => {
      if (socket.destroyed) { upstream.destroy(); return; }
      socket.pipe(upstream).pipe(socket);
      socket.resume();
    });
  });
  let healthTimer, initialHealthTimer, watcher;
  try {
    await new Promise((resolve, reject) => {
      front.once('error', reject);
      front.listen(publicPort, '127.0.0.1', resolve);
    });
    await require('./open-orange-d1.cjs').prepareDevDatabase({cli, project, config: runtimeConfig, environment: engineEnv});
  } catch (error) {
    await cleanup();
    throw error;
  }
  const shutdown = (reason, signal = 'SIGTERM') => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopReason = reason;
    exitCode = reason === 'supervisor_signal' ? 0 : 1;
    if (front.listening) front.close();
    for (const wake of waiters) wake();
    waiters = [];
    if (!backends.size) { void cleanup().finally(() => process.exit(exitCode)); return; }
    for (const backend of backends) stopBackend(backend, reason, signal);
  };
  const inspectBackend = async backend => {
    let socketCount, socketLimit;
    try {
      const sockets = await inspectPrivateDevApiSockets(backend.child.pid);
      if (shuttingDown || backend !== current || replacing) return;
      socketCount = sockets.count;
      socketLimit = sockets.limit;
      if (sockets.exceeded) {
        // Stranded sockets exhaust the Mac's shared ephemeral ports, which also
        // breaks Staging Pipelines and chats on this host. Replace before that.
        logHealth('warn', 'worker_replace_requested', {reason: 'socket_budget', socketCount, socketLimit}, backend);
        requestReplace('socket_budget');
        return;
      }
    } catch (error) {
      logHealth('warn', 'socket_budget_unavailable', {errorName: error?.name, errorCode: error?.code}, backend);
    }
    if (shuttingDown || backend !== current || replacing) return;
    if (process.platform === 'darwin' && performance.now() >= backend.nextMemorySampleAt) {
      backend.nextMemorySampleAt = performance.now() + MEMORY_SAMPLE_INTERVAL_MS;
      try {
        const exceeded = backend.memory.observe(await readWorkerFootprints(backend.child.pid));
        if (shuttingDown || backend !== current || replacing) return;
        if (exceeded) {
          logHealth('warn', 'worker_replace_requested', {reason: 'memory_budget', ...exceeded}, backend);
          requestReplace('memory_budget');
          return;
        }
      } catch (error) {
        backend.memory.observe([]);
        logHealth('warn', 'memory_budget_unavailable', {errorName: error?.name, errorCode: error?.code}, backend);
      }
    }
    if (shuttingDown || backend !== current || replacing) return;
    const probeStartedAt = performance.now();
    let httpStatus;
    const probeFields = () => ({httpStatus, socketCount, socketLimit,
      probeMs: Math.round(performance.now() - probeStartedAt)});
    try {
      const result = await probe(backend, { liveness: true });
      httpStatus = result.httpStatus;
      if (shuttingDown || backend !== current || replacing) return;
      if (!result.healthy) throw Error('Development API health unavailable');
      const observed = backend.health.observe(true);
      const fields = probeFields();
      if (observed.recovered) logHealth('log', 'readiness_recovered', {...fields,
        failedProbeCount: observed.failedProbeCount, failureWindowMs: observed.failureWindowMs}, backend);
      else if (fields.probeMs >= 1000 || (socketLimit > 0 && socketCount >= socketLimit * 0.75)) {
        logHealth('warn', 'readiness_degraded', fields, backend);
      }
    } catch (error) {
      if (shuttingDown || backend !== current || replacing) return;
      const observed = backend.health.observe(false);
      logHealth('warn', 'readiness_failed', {...probeFields(), ...observed,
        errorName: error?.name, errorCode: error?.cause?.code ?? error?.code}, backend);
      // Persistent signing keys, accounts and Worker storage stay in their
      // original paths; a warm replacement takes over before this one stops.
      if (observed.restart) requestReplace('readiness_timeout');
    }
  };
  const inspectHealth = async () => {
    if (shuttingDown || checkingHealth || replacing || !current) return;
    checkingHealth = true;
    // A budget-triggered replacement can return before the liveness probe.
    // Always release the guard so the next backend is monitored too.
    try { await inspectBackend(current); }
    finally { checkingHealth = false; }
  };
  healthTimer = setInterval(inspectHealth, 30000);
  healthTimer.unref();
  initialHealthTimer = setTimeout(inspectHealth, 1000);
  initialHealthTimer.unref();
  watcher = require('chokidar').watch([path.join(packageRoot, 'src'), path.join(root, 'ee/packages'), path.join(root, 'packages/edition-spi'), path.join(root, 'packages/types/src'),
    path.join(root, 'packages/types/schema/public-api.openapi.yaml'),
    path.join(packageRoot, 'wrangler.toml'), path.join(packageRoot, 'wrangler.public-api.dev.toml')],
    {ignoreInitial: true, ignored: (p) => /\.(test|spec)\.[cm]?[jt]sx?$|[\\/]__tests__[\\/]/.test(p)});
  watcher.on('all', () => {
    staleRetries = 0;
    lastSourceChangeAt = performance.now();
    sourceStaleSince ??= lastSourceChangeAt;
    if (!sourceTimer) scheduleSourceReplace();
  });
  engine.closed.then(() => shutdown('engine_exit'));
  email?.onExit(() => shutdown('email_bridge_exit'));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => shutdown('supervisor_signal', signal));
  // Agents can ask for a fresh Worker without dropping the port: kill -USR2 <pid>.
  process.on('SIGUSR2', () => requestReplace('requested'));
  requestReplace('initial');
  return front;
}
module.exports = {start};
// Exit on startup failure so launchd retries; a live child (such as the email
// bridge) must not keep a launcher that never opened the API port running.
if (require.main === module) start().catch(error => {console.error(error.message); process.exit(1);});
