const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { selectDevCommands } = require('./dev');
const { isolateWindowsDevEnvironment } = require('./dev-windows-terminal');
const { configureLocalDevNodeCa } = require('./local-dev-node-ca');
const { resolveManagedDeviceDevPolicy } = require('./resolve-managed-device-dev-policy');
const { scripts } = require('../../package.json');
const { scripts: desktopScripts } = require('../../packages/desktop-app/package.json');
const { scripts: webScripts } = require('../../packages/web-app/package.json');

test('dev Node clients trust the signed local HTTPS certificate', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-dev-ca-'));
  const rootCaPath = path.join(directory, 'rootCA.pem');
  fs.writeFileSync(rootCaPath, 'test root CA', 'utf8');
  const env = {};
  try {
    assert.equal(
      configureLocalDevNodeCa({
        env,
        runMkcert: () => ({ status: 0, stdout: `${directory}\n` }),
      }),
      rootCaPath
    );
    assert.equal(env.NODE_EXTRA_CA_CERTS, rootCaPath);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('development commands select services without implicit machine cleanup', () => {
  assert.deepEqual(selectDevCommands({ platform: 'darwin' }), {
    command: 'sh',
    args: [path.join('scripts', 'dev', 'dev-tmux.sh')],
  });
  assert.deepEqual(selectDevCommands({ platform: 'win32' }), {
    command: 'node',
    args: [path.join('scripts', 'dev', 'dev-windows-terminal.js')],
  });
  assert.doesNotMatch(scripts.dev, /LEAN_VM|guardian|cleanup/i);
  assert.doesNotMatch(scripts['dev:web-mobile'], /LEAN_VM|guardian|cleanup/i);
  assert.match(scripts.dev, /AGLIT_DEV_WITH_PUBLIC_API=1/);
  assert.match(scripts.dev, /AGLIT_DEV_WITH_WEB=1/);
  assert.match(scripts.dev, /AGLIT_DEV_WITH_MOBILE=1/);
  assert.match(scripts.dev, /AGLIT_DEV_BOOT_MOBILE_SIMULATOR=0/);
  assert.match(scripts['dev:web'], /AGLIT_DEV_WITH_PUBLIC_API=1/);
  assert.match(scripts['dev:lean'], /AGLIT_DEV_WITH_PUBLIC_API=0/);
  assert.match(scripts['dev:lean'], /AGLIT_DEV_WITH_WEB=0/);
  assert.match(scripts['dev:all'], /AGLIT_DEV_WITH_MOBILE=1/);
  assert.match(scripts['dev:full'], /AGLIT_DEV_WITH_MOBILE=1/);
  assert.match(scripts['dev:mobile'], /AGLIT_DEV_BOOT_MOBILE_SIMULATOR=0/);
  assert.match(scripts['dev:mobile-sim'], /AGLIT_DEV_BOOT_MOBILE_SIMULATOR=0/);
  assert.match(scripts['dev:web-mobile'], /AGLIT_DEV_DESKTOP_ONLY=1/);
  assert.match(scripts['dev:web-mobile'], /AGLIT_DEV_WITH_PUBLIC_API=1/);
  assert.match(scripts['dev:web-mobile'], /AGLIT_DEV_WITH_WEB=1/);
  assert.match(scripts['dev:web-mobile'], /AGLIT_DEV_WITH_MOBILE=1/);
  assert.match(scripts['dev:web-mobile'], /AGLIT_DEV_BOOT_MOBILE_SIMULATOR=0/);
  assert.match(desktopScripts.dev, /AGLIT_DEV_WITH_PUBLIC_API=1/);
  assert.match(desktopScripts['dev:lean'], /AGLIT_DEV_WITH_PUBLIC_API=0/);
});

test('Windows dev separates inherited packaged identity and storage', () => {
  const appData = path.join('C:', 'Users', 'User', 'AppData', 'Roaming');
  const env = {
    AGLIT_USER_DATA_PATH: path.join(appData, 'Aglit AI'),
    AGLIT_DEPLOY_GENERATION_ID: 'packaged-generation',
    AGLIT_REMOTE_ACCESS_DEVICE_ID: 'packaged-device',
    AGLIT_MANAGED_DEVICE_ID: 'packaged-device',
    AGLIT_IS_PACKAGED: '1',
    AGLIT_MANAGED_DEVICE: '1',
    AGLIT_RUNTIME_MODE: 'production',
  };
  isolateWindowsDevEnvironment(env, appData);
  assert.equal(env.AGLIT_USER_DATA_PATH, path.join(appData, 'Aglit AI (Dev)'));
  assert.equal(env.AGLIT_DEPLOY_GENERATION_ID, undefined);
  assert.equal(env.AGLIT_REMOTE_ACCESS_DEVICE_ID, undefined);
  assert.equal(env.AGLIT_MANAGED_DEVICE_ID, undefined);
  assert.equal(env.AGLIT_IS_PACKAGED, '0');
  assert.equal(env.AGLIT_MANAGED_DEVICE, '0');
  assert.equal(env.AGLIT_RUNTIME_MODE, 'development');

  const customEnv = { AGLIT_USER_DATA_PATH: path.join(appData, 'my-isolated-dev') };
  isolateWindowsDevEnvironment(customEnv, appData);
  assert.equal(customEnv.AGLIT_USER_DATA_PATH, path.join(appData, 'my-isolated-dev'));
});

test('dev commands never trigger an implicit workspace dependency relink', () => {
  const workspaceConfig = fs.readFileSync(
    path.join(__dirname, '..', '..', 'pnpm-workspace.yaml'),
    'utf8'
  );

  assert.match(workspaceConfig, /^verifyDepsBeforeRun: false$/m);
});

test('local managed VM dev inherits only the registry-backed remote 2FA policy', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-managed-dev-policy-'));
  const prodSettingsPath = path.join(directory, 'system-settings.json');
  const registryPath = path.join(directory, 'managed-device-registry.json');
  fs.writeFileSync(
    prodSettingsPath,
    JSON.stringify({
      settings: { runInVirtualMachine: true, remoteAccessDeviceId: 'demo-device' },
    })
  );
  fs.writeFileSync(
    registryPath,
    JSON.stringify([
      {
        deviceId: 'demo-device',
        remoteAccess: { enabled: true, requireTwoFactor: false },
      },
    ])
  );

  assert.deepEqual(
    resolveManagedDeviceDevPolicy({
      platform: 'darwin',
      prodSettingsPath,
      registryPath,
    }),
    { deviceId: 'demo-device', requireTwoFactor: false }
  );

  const tmuxScript = fs.readFileSync(path.join(__dirname, 'dev-tmux.sh'), 'utf8');
  assert.match(tmuxScript, /resolve-managed-device-dev-policy\.js/);
  assert.match(tmuxScript, /export AGLIT_MANAGED_REQUIRE_TWO_FACTOR=/);
  assert.doesNotMatch(tmuxScript, /export AGLIT_MANAGED_DEVICE=/);
});

test('local web dev keeps public API requests same-origin for auth cookies', () => {
  assert.doesNotMatch(webScripts['dev:app:local'], /VITE_PUBLIC_API_BASE_URL/);
  assert.doesNotMatch(webScripts['dev:local'], /VITE_PUBLIC_API_BASE_URL/);

  const webConfig = fs.readFileSync(
    path.join(__dirname, '..', '..', 'packages', 'web-app', 'src', 'config.ts'),
    'utf8'
  );
  assert.match(webConfig, /if \(isLocalWebDevHost\(hostname\)\)[\s\S]*return '\/api'/);
});

test('shared dev ports do not overlap the managed generation pool', () => {
  const tmuxScript = fs.readFileSync(path.join(__dirname, 'dev-tmux.sh'), 'utf8');
  const desktopOnlyScript = fs.readFileSync(
    path.join(__dirname, '..', 'dev-desktop-only.js'),
    'utf8'
  );
  assert.match(tmuxScript, /SERVER_PORT="\$\{SERVER_PORT:-55217\}"/);
  assert.match(tmuxScript, /default_local_remote_access_origin="http:\/\/127\.0\.0\.1:55218"/);
  assert.doesNotMatch(
    tmuxScript,
    /default_local_remote_access_origin="http:\/\/127\.0\.0\.1:49118"/
  );
  assert.match(tmuxScript, /AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN/);
  assert.match(
    tmuxScript,
    /export AGLIT_DEV_USE_PACKAGED_USER_DATA="\$\{AGLIT_DEV_USE_PACKAGED_USER_DATA:-0\}"/
  );
  assert.match(tmuxScript, /local_remote_access_origin_matches/);
  assert.match(desktopOnlyScript, /devEnv\.SERVER_PORT \|\|= '55217'/);
  assert.match(
    desktopOnlyScript,
    /devEnv\.AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN \|\|= 'http:\/\/127\.0\.0\.1:55218'/
  );
  const publicApiDevScript = fs.readFileSync(
    path.join(
      __dirname,
      '..',
      '..',
      'packages',
      'public-api',
      'infra',
      'scripts',
      'dev-local.js'
    ),
    'utf8'
  );
  assert.match(publicApiDevScript, /AGLIT_LOCAL_REMOTE_ACCESS_ORIGIN/);
  assert.match(publicApiDevScript, /AGLIT_LOCAL_REMOTE_ACCESS_PORT/);
  assert.match(publicApiDevScript, /'http:\/\/127\.0\.0\.1:55218'/);
  assert.doesNotMatch(
    publicApiDevScript,
    /explicitOrigin \|\|[\s\S]*'http:\/\/127\.0\.0\.1:49118'/
  );
  assert.match(desktopOnlyScript, /devEnv\.REMOTE_CHAT_PORT \|\|= '55219'/);
  assert.match(desktopOnlyScript, /devEnv\.REMOTE_WEBHOOK_PORT \|\|= '55220'/);
  assert.match(desktopOnlyScript, /devEnv\.ELECTRON_BRIDGE_PORT \|\|= '55221'/);
  assert.match(desktopOnlyScript, /devEnv\.AGLIT_DEV_WITH_PUBLIC_API \|\|= '1'/);
  assert.match(desktopOnlyScript, /devEnv\.AGLIT_PUBLIC_API_DEV_WITH_MODEL_PROXY \|\|= '0'/);
  assert.match(desktopOnlyScript, /devEnv\.AGLIT_DEV_WITH_WEB \|\|= '1'/);
  const devWatchScript = fs.readFileSync(path.join(__dirname, 'dev-watch.js'), 'utf8');
  assert.match(devWatchScript, /'@aglit-ai\/web-app', 'run', 'dev:app:local'/);
  assert.match(desktopOnlyScript, /AGLIT_CODEX_SIGNED_PROXY_PORT \|\| '49281'/);
  assert.match(desktopOnlyScript, /devEnv\.AGLIT_LOCAL_MODEL_PROXY_BASE_URL \|\|=/);
  assert.match(desktopOnlyScript, /configuredPublicProxyIsUnstartedLocalWorker/);
  assert.match(
    desktopOnlyScript,
    /devEnv\.AGLIT_PUBLIC_MODEL_PROXY_BASE_URL = signedModelProxyBaseUrl/
  );
  assert.doesNotMatch(tmuxScript, /Replacing stale tmux dev session/);
  assert.doesNotMatch(tmuxScript, /tmux kill-session/);
  assert.match(tmuxScript, /is_port_listening "\$SERVER_PORT"/);
  assert.match(tmuxScript, /is_port_listening 5174/);
  assert.match(tmuxScript, /keep-desktop-vite\.js/);
  assert.match(tmuxScript, /keep-local-dev\.js/);
  assert.match(tmuxScript, /recover_dev_session_services/);
  assert.match(tmuxScript, /ensure-local-aglit-dev\.js/);
});

test('existing tmux always wins before native helper builds', () => {
  const tmuxScript = fs.readFileSync(path.join(__dirname, 'dev-tmux.sh'), 'utf8');
  const fastPath = tmuxScript.indexOf('# Absolute fast path');
  const gcloudSetup = tmuxScript.indexOf('ensure-gcloud.js');
  const nativeBuild = tmuxScript.indexOf('build:sdk-xpc-broker');

  assert.ok(fastPath >= 0);
  assert.ok(fastPath < gcloudSetup);
  assert.ok(fastPath < nativeBuild);
  assert.match(
    tmuxScript.slice(fastPath, gcloudSetup),
    /reuse_or_wait_for_dev_session[\s\S]*exit 0/
  );
  assert.doesNotMatch(tmuxScript, /lean-vm|low-resource-run|vm-resource-guardian/);
  assert.match(tmuxScript, /tmux switch-client -t "\$SESSION_NAME"/);
  assert.match(tmuxScript, /exec tmux attach-session -t "\$SESSION_NAME"/);
  assert.doesNotMatch(tmuxScript, /AGLIT_DEV_RESTART/);
  assert.doesNotMatch(tmuxScript, /tmux kill-session/);
});

test('desktop and Electron launchers refuse live duplicate owners', () => {
  const desktopDevScript = fs.readFileSync(
    path.join(__dirname, '..', '..', 'packages', 'desktop-app', 'scripts', 'run-dev.js'),
    'utf8'
  );
  const electronLaunchScript = fs.readFileSync(
    path.join(__dirname, '..', '..', 'packages', 'desktop-app', 'scripts', 'launch-electron.js'),
    'utf8'
  );

  assert.match(desktopDevScript, /flag: 'wx'/);
  assert.match(desktopDevScript, /Existing desktop dev instance owns the workspace/);
  assert.doesNotMatch(desktopDevScript, /killProcessTree/);
  assert.match(desktopDevScript, /const enableStandaloneApiDev =/);
  assert.match(desktopDevScript, /--label desktop-api/);
  assert.match(desktopDevScript, /pnpm run dev:api/);
  const devServiceScript = fs.readFileSync(
    path.join(__dirname, '..', '..', 'packages', 'desktop-app', 'scripts', 'run-dev-service.js'),
    'utf8'
  );
  assert.match(devServiceScript, /Service exited without a live listener/);
  assert.match(devServiceScript, /AGLIT_DEV_SERVICE_RESTART_TRIES/);
  assert.match(electronLaunchScript, /aglit-ai-dev-electron-launch\.lock/);
  assert.match(electronLaunchScript, /Reusing dev Electron owned by launcher/);
  assert.match(electronLaunchScript, /if \(isDevMode && !acquireDevLauncherLock\(\)\)/);
});

test('public API stack retries transient worker exits during concurrent startup', () => {
  const publicApiStack = fs.readFileSync(path.join(__dirname, 'run-public-api-stack.sh'), 'utf8');
  assert.match(publicApiStack, /concurrently -k --restart-tries 3 --restart-after 2000/);
  assert.match(publicApiStack, /AGLIT_PUBLIC_API_DEV_PRIORITY.*100/);
  assert.match(publicApiStack, /aglit-ai-public-api-dev\.lock/);
  assert.match(publicApiStack, /refusing to launch a duplicate/);
  assert.match(publicApiStack, /starting only the missing Public API workers/);

  const publicApiDev = fs.readFileSync(
    path.join(__dirname, '..', '..', 'packages', 'public-api', 'infra', 'scripts', 'dev-local.js'),
    'utf8'
  );
  assert.match(publicApiDev, /existingPriority > requestedPriority/);
  assert.match(publicApiDev, /leaving it running/);
  assert.match(publicApiDev, /const isolateLocalKv = !isProdMode/);
  assert.match(publicApiDev, /const useRemoteKv = isProdMode/);
  assert.match(publicApiDev, /function enableRemoteKvBindings\(/);
  assert.doesNotMatch(publicApiDev, /wranglerArgs.push\('--remote'\)/);
  assert.match(publicApiDev, /wranglerArgs.push\('--local'\)/);
});

test('local HTTPS Vite HMR is demuxed for app vs desktop', () => {
  const desktopViteConfig = fs.readFileSync(
    path.join(__dirname, '..', '..', 'packages', 'desktop-app', 'vite.config.ts'),
    'utf8'
  );
  const webAppViteConfig = fs.readFileSync(
    path.join(__dirname, '..', '..', 'packages', 'web-app', 'vite.config.app.ts'),
    'utf8'
  );
  assert.match(desktopViteConfig, /LOCAL_DESKTOP_VITE_HMR_PATH = '\/__vite_hmr_desktop'/);
  assert.match(desktopViteConfig, /rewriteViteClientHmrForPublicHttpsOrigin/);
  assert.match(desktopViteConfig, /x-forwarded-host/);
  assert.match(desktopViteConfig, /const hmrPort = \$\{LOCAL_PUBLIC_HMR_CLIENT_PORT\}/);
  assert.match(webAppViteConfig, /path: '\/__vite_hmr_app'/);
});

test('concurrent dev callers serialize shared tmux startup', () => {
  const tmuxScript = fs.readFileSync(path.join(__dirname, 'dev-tmux.sh'), 'utf8');
  assert.match(tmuxScript, /aglit-ai-dev-start\.lock/);
  assert.match(tmuxScript, /Another dev startup owns the shared stack/);
  assert.match(tmuxScript, /release_dev_start_lock/);
});

test('local OAuth callbacks bridge to the canonical public app host', () => {
  const bridgeScript = fs.readFileSync(
    path.join(__dirname, '..', '..', 'packages', 'web-app', 'public', 'oauth-callback-bridge.js'),
    'utf8'
  );
  const homePageSource = fs.readFileSync(
    path.join(__dirname, '..', '..', 'packages', 'web-app', 'src', 'pages', 'HomePage.tsx'),
    'utf8'
  );

  assert.match(bridgeScript, /const LOCAL_APP_HOSTNAME = 'app\.aglit\.dev'/);
  assert.match(bridgeScript, /window\.location\.port === '' \|\| window\.location\.port === '443'/);
  assert.doesNotMatch(bridgeScript, /href: window\.location\.href/);
  assert.match(homePageSource, /getLocalAppPublicOrigin\(\)/);
  assert.doesNotMatch(homePageSource, /window\.location\.hostname}:6173/);

  const desktopApiConfigSource = fs.readFileSync(
    path.join(__dirname, '..', '..', 'packages', 'desktop-app', 'src', 'config', 'api.ts'),
    'utf8'
  );
  assert.match(
    desktopApiConfigSource,
    /isRemoteDevHostLocation\(window\.location\)[\s\S]*!isBrowserHostedAppHostname\(window\.location\.hostname\)/
  );

  const publicApiDevProxySource = fs.readFileSync(
    path.join(__dirname, '..', '..', 'packages', 'public-api', 'infra', 'scripts', 'dev-local.js'),
    'utf8'
  );
  const callbackRoute = publicApiDevProxySource.indexOf("normalizedPathname === '/oauth/callback'");
  const desktopRuntimeRoute = publicApiDevProxySource.indexOf(
    'LOCAL_DESKTOP_RUNTIME_EXACT_PATHS.has(normalizedPathname)',
    callbackRoute
  );
  assert.ok(callbackRoute >= 0);
  assert.ok(desktopRuntimeRoute > callbackRoute);
  assert.match(publicApiDevProxySource, /localDesktopViteImporters/);
  assert.match(publicApiDevProxySource, /isKnownLocalDesktopViteImporter\(url\.href\)/);
  assert.match(publicApiDevProxySource, /forgetLocalDesktopViteImporter\(rawUrl\)/);
  assert.match(publicApiDevProxySource, /isWebAppViteDepPath\(normalizedPathname\)/);
  assert.match(publicApiDevProxySource, /isDesktopViteDepPath\(normalizedPathname\)/);
  assert.match(publicApiDevProxySource, /LOCAL_DESKTOP_VITE_HMR_PATH = '\/__vite_hmr_desktop'/);
  assert.match(publicApiDevProxySource, /LOCAL_APP_VITE_HMR_PATH = '\/__vite_hmr_app'/);
  assert.match(publicApiDevProxySource, /isDesktopViteHmrPath\(requestPathname\)/);
  assert.match(publicApiDevProxySource, /x-aglit-local-dev-surface/);
  assert.match(publicApiDevProxySource, /Restarting local worker in/);
  assert.match(publicApiDevProxySource, /Exhausted local recovery attempts/);
  assert.match(
    publicApiDevProxySource,
    /resolveLocalAppHostUpstream\(requestPathname, req\.headers, req\.url, req\.method\)/
  );
});

const vm = require('node:vm');

test('canonical local app host survives inherited legacy routing settings', () => {
  const source = fs.readFileSync(path.join(__dirname, '../../packages/public-api/infra/scripts/dev-local.js'), 'utf8');
  const start = source.indexOf('function isLocalAppProxyHostname(hostname)');
  const end = source.indexOf('const LOCAL_DEVICE_API_CORS_ALLOW_HEADERS', start);
  const context = { DEFAULT_LOCAL_APP_HOST: 'app.aglit.dev', configuredLocalDomainRoot: () => 'aglit.dev' };
  vm.createContext(context);
  vm.runInContext(source.slice(start, end), context);
  assert.equal(context.isLocalAppProxyHostname('console.aglit.app'), true);
  assert.equal(context.isLocalAppProxyHostname('app.aglit.dev'), true);
  assert.equal(context.isLocalAppProxyHostname('unrelated.example'), false);
});
