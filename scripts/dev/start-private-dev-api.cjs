#!/usr/bin/env node
'use strict';
// Local Worker execution with its own storage and signing keys. This adapter
// has no deployment path and never loads the operator's production environment.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {spawn} = require('node:child_process');
const {parse} = require('smol-toml');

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
    main: path.join(packageRoot, 'src/worker/public-api-worker.ts'),
    no_bundle: false,
    find_additional_modules: false,
    compatibility_date: original.compatibility_date,
    compatibility_flags: original.compatibility_flags,
    // Follow authored shared types instead of the dist tree rewritten by native
    // preparation. Keep subpath aliases explicit because esbuild aliases prefixes.
    alias: Object.fromEntries([
      ['@aglit-ai/types', 'index.ts'],
      ['@aglit-ai/types/generated', 'generated'],
      ['@aglit-ai/types/schema', '../schema'],
      ...['tool-types', 'employee-task-delegation', 'device-registration',
        'device-metadata-refresh', 'task-email-template', 'pipeline-native-execution',
        'device-control'].map(name => ['@aglit-ai/types/' + name, name + '.ts']),
    ].map(([specifier, relative]) => [specifier, path.join(root, 'packages/types/src', relative)])),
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
      AGLIT_DATADOG_LOGS_ENABLED: '0',
      AGLIT_DATADOG_METRICS_ENABLED: '0',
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
      sandbox: true, bundleId: config.vars.APPLE_BUNDLE_ID,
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
  const engine = await startEngine({ directory: engineDirectory, engineBinary });
  const engineEnv = {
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
  let worker;
  try {
    await require('./open-orange-d1.cjs').prepareDevDatabase({cli, project, config: runtimeConfig, environment: engineEnv});
    worker = spawn(process.execPath, [cli, 'serve', '-c', orangeConfig, '--ip', '127.0.0.1', '--port', '58887'],
      {cwd: project, env: engineEnv, stdio: 'inherit', detached: process.platform === 'darwin'});
  } catch (error) {
    await engine.stop();
    await apns?.stop();
    await email?.stop();
    for (const file of runtimeEnvFiles) fs.rmSync(file, {force: true});
    throw error;
  }
  let shuttingDown = false;
  let stopReason = 'unexpected_exit';
  let checkingHealth = false, healthReady = false;
  const workerStartedAt = performance.now();
  const logHealth = (level, event, fields = {}) => console[level]('[dev-api-health] ' + JSON.stringify({
    event, at: new Date().toISOString(), supervisorPid: process.pid, workerPid: worker.pid,
    uptimeMs: Math.round(performance.now() - workerStartedAt), ...fields,
  }));
  const stopWorker = (reason, signal = 'SIGTERM', fields = {}) => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopReason = reason;
    logHealth('warn', 'worker_stop_requested', {reason, signal, ...fields});
    worker.kill(signal);
    // OpenOrange's CLI owns an HTTP runner. Long-lived requests can keep the
    // runner draining indefinitely after it closes the listening socket.
    if (process.platform === 'darwin') {
      const deadline = setTimeout(() => {
        try { process.kill(-worker.pid, 'SIGKILL'); }
        catch (error) { if (error.code !== 'ESRCH') logHealth('error', 'worker_stop_failed', {errorCode: error.code}); }
      }, 15000);
      deadline.unref();
      worker.once('exit', () => clearTimeout(deadline));
    }
  };
  worker.once('spawn', () => logHealth('log', 'worker_spawned'));
  const {createPrivateDevApiHealthPolicy, PRIVATE_DEV_API_HEALTH_TIMEOUT_MS} = require('./private-dev-api-health.cjs');
  const healthPolicy = createPrivateDevApiHealthPolicy();
  const {inspectPrivateDevApiSockets} = require('./private-dev-api-socket-budget.cjs');
  const {createPrivateDevApiMemoryBudget, readWorkerdFootprints, MEMORY_SAMPLE_INTERVAL_MS} = require('./private-dev-api-memory-budget.cjs');
  const memoryBudget = createPrivateDevApiMemoryBudget();
  let nextMemorySampleAt = workerStartedAt + MEMORY_SAMPLE_INTERVAL_MS;
  const inspectHealth = async () => {
    if (shuttingDown || checkingHealth) return;
    checkingHealth = true;
    let socketCount, socketLimit;
    try {
      const sockets = inspectPrivateDevApiSockets(worker.pid);
      socketCount = sockets.count;
      socketLimit = sockets.limit;
      if (sockets.exceeded) {
        // Stranded sockets exhaust the Mac's shared ephemeral ports, which also
        // breaks Staging Pipelines and chats on this host. Restart before that.
        stopWorker('socket_budget', 'SIGTERM', {socketCount, socketLimit});
        return;
      }
    } catch (error) {
      logHealth('warn', 'socket_budget_unavailable', {errorName: error?.name, errorCode: error?.code});
    }
    if (process.platform === 'darwin' && healthReady && performance.now() >= nextMemorySampleAt) {
      nextMemorySampleAt = performance.now() + MEMORY_SAMPLE_INTERVAL_MS;
      try {
        const exceeded = memoryBudget.observe(await readWorkerdFootprints(worker.pid));
        if (shuttingDown) return;
        if (exceeded) {
          stopWorker('memory_budget', 'SIGTERM', exceeded);
          return;
        }
      } catch (error) {
        memoryBudget.observe([]);
        logHealth('warn', 'memory_budget_unavailable', {errorName: error?.name, errorCode: error?.code});
      }
    }
    if (shuttingDown) return;
    const probeStartedAt = performance.now();
    let httpStatus;
    const probeFields = () => ({httpStatus, socketCount, socketLimit,
      probeMs: Math.round(performance.now() - probeStartedAt)});
    try {
      const response = await fetch('http://127.0.0.1:58887/health', {
        headers: privateDevHealthHeaders(origins.appHost, Boolean(account)), signal: AbortSignal.timeout(PRIVATE_DEV_API_HEALTH_TIMEOUT_MS),
      });
      httpStatus = response.status;
      const health = await response.json();
      if (shuttingDown) return;
      if (response.status !== 200 || health.status !== 'healthy' || health.environment !== 'development')
        throw Error('Development API health unavailable');
      const result = healthPolicy.observe(true);
      const fields = probeFields();
      if (result.recovered) logHealth('log', 'readiness_recovered', {...fields,
        failedProbeCount: result.failedProbeCount, failureWindowMs: result.failureWindowMs});
      else if (!healthReady) logHealth('log', 'readiness_ready', fields);
      else if (fields.probeMs >= 1000 || (socketLimit > 0 && socketCount >= socketLimit * 0.75)) {
        logHealth('warn', 'readiness_degraded', fields);
      }
      healthReady = true;
    } catch (error) {
      if (shuttingDown) return;
      const result = healthPolicy.observe(false);
      logHealth('warn', 'readiness_failed', {...probeFields(), ...result,
        errorName: error?.name, errorCode: error?.cause?.code ?? error?.code});
      if (result.restart) {
        // Stop only this launcher's child. launchd owns recovery; persistent
        // signing keys, accounts and Worker storage stay in their original paths.
        stopWorker('readiness_timeout');
      }
    } finally { checkingHealth = false; }
  };
  const healthTimer = setInterval(inspectHealth, 30000);
  healthTimer.unref();
  const initialHealthTimer = setTimeout(inspectHealth, 1000);
  initialHealthTimer.unref();
  const watcher = require('chokidar').watch([path.join(packageRoot, 'src'), path.join(root, 'packages/types/src'),
    path.join(packageRoot, 'wrangler.toml'), path.join(packageRoot, 'wrangler.public-api.dev.toml')], {ignoreInitial: true});
  watcher.on('all', () => stopWorker('source_changed'));
  engine.closed.then(() => stopWorker('engine_exit'));
  const cleanup = async () => {
    await watcher.close();
    await engine.stop();
    shuttingDown = true;
    clearInterval(healthTimer); clearTimeout(initialHealthTimer);
    await email?.stop();
    await apns?.stop();
    for (const file of runtimeEnvFiles) fs.rmSync(file, {force: true});
  };
  email?.onExit(() => stopWorker('email_bridge_exit'));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    stopWorker('supervisor_signal', signal);
  });
  worker.once('error', error => {
    logHealth('error', 'worker_error', {errorName: error.name, errorCode: error.code});
    void cleanup().finally(() => {process.exitCode = 1;});
  });
  worker.once('exit', (code, signal) => {
    logHealth('log', 'worker_exited', {reason: stopReason, code, signal});
    void cleanup().finally(() => process.exit(code ?? 1));
  });
  return worker;
}
module.exports = {start};
if (require.main === module) start().catch(error => {console.error(error.message); process.exitCode = 1;});
