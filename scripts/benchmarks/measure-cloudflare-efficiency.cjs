/* Local-only request-count measurement. Never calls a deployed Worker or deploys. */
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const {
  readFileSync,
  writeFileSync,
  mkdtempSync,
  mkdirSync,
  cpSync,
  rmSync,
} = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const repo = path.resolve(__dirname, '../..');
const dependencies = createRequire(
  process.env.AGLIT_BENCH_DEPENDENCY_PACKAGE ||
    path.join(repo, 'packages/public-api/package.json')
);
const ts = dependencies('typescript');
const { unstable_dev, experimental_readRawConfig } = dependencies('wrangler');
const base = process.argv[2];
if (!base) throw new Error('Pass the before-change Git revision.');
const readBefore = (file) =>
  execFileSync('git', ['show', `${base}:${file}`], {
    cwd: repo,
    encoding: 'utf8',
  });
const compile = (source) =>
  ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
const storeFile =
  'packages/desktop-app/src/stores/remoteDeviceInventoryStore.ts';
const storeExports = {};
new Function(
  'require',
  'exports',
  compile(readFileSync(path.join(repo, storeFile), 'utf8'))
)(dependencies, storeExports);

async function measureInventory() {
  let requests = 0;
  const server = createServer((_req, res) => {
    requests++;
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        success: true,
        devices: [{ deviceId: 'device-a', deviceName: 'Device A' }],
        totalDevices: 1,
      })
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = `http://127.0.0.1:${server.address().port}`;
    const client = {
      invoke: async () => (await fetch(`${origin}/users/me/devices`)).json(),
    };
    const bootstrap = readBefore(
      'packages/desktop-app/src/hooks/useRemoteAppBootstrap.tsx'
    );
    const helpers = bootstrap.slice(
      bootstrap.indexOf('const REMOTE_USER_DEVICE_LIST_CACHE_MS ='),
      bootstrap.indexOf('const areRemoteHeaderDeviceListsEquivalent')
    );
    assert(helpers.includes('const loadRemoteUserDeviceList ='));
    const history = readBefore(
      'packages/desktop-app/src/stores/sessionHistoryStore.ts'
    );
    const targets = history.slice(
      history.indexOf('const recentChatTargets = async'),
      history.indexOf('const loadRecentConversationSummaries =')
    );
    const before = new Function(
      'publicApiClient',
      'createPublicApiClient',
      'window',
      'console',
      'getRemotePublicApiAuthHeaders',
      compile(
        helpers +
          targets +
          '\nconst result = { bootstrap: () => loadRemoteUserDeviceList(publicApiClient), history: recentChatTargets };'
      ) + '\nreturn result;'
    )(
      client,
      () => client,
      { location: { origin } },
      { info() {}, warn() {} },
      () => ({})
    );
    await Promise.all([
      before.bootstrap(),
      before.bootstrap(),
      before.bootstrap(),
      before.history(),
    ]);
    for (let i = 0; i < 10; i++) await before.history();
    const beforeRequests = requests;
    requests = 0;
    const store = storeExports.createRemoteDeviceInventoryStore({
      getScopeKey: () => 'account-a',
    });
    const load = () => store.getState().load(() => client.invoke());
    await Promise.all([load(), load(), load(), load()]);
    for (let i = 0; i < 10; i++) await load();
    assert.equal(beforeRequests, 12);
    assert.equal(requests, 1);
    return {
      scenario:
        'bootstrap, names, header and history, then ten history refreshes within 30 seconds',
      beforeRequests,
      afterRequests: requests,
      reductionPercent: 100 * (1 - requests / beforeRequests),
    };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
async function measureAssetRouting() {
  const fixture = mkdtempSync(path.join(tmpdir(), 'aglit-cloudflare-assets-'));
  const results = {};
  try {
    mkdirSync(path.join(fixture, 'public/assets'), { recursive: true });
    writeFileSync(
      path.join(fixture, 'public/assets/app-123.js'),
      'export const app = true;'
    );
    writeFileSync(
      path.join(fixture, 'public/index.html'),
      '<html>public shell fixture</html>'
    );
    writeFileSync(path.join(fixture, 'public/favicon.png'), 'favicon');
    cpSync(
      path.join(repo, 'packages/public-api/static-asset-headers'),
      path.join(fixture, 'public/_headers')
    );
    writeFileSync(
      path.join(fixture, 'worker.js'),
      `export default { async fetch(request, env) {
      const url = new URL(request.url);
      const response = url.pathname.startsWith('/assets/') || url.pathname === '/favicon.png'
        ? await env.ASSETS.fetch(request) : new Response('Unauthorized', {status:401});
      const result = new Response(response.body,response); result.headers.set('x-benchmark-worker','1'); return result;
    } };`
    );
    const configPath = path.join(repo, 'packages/public-api/wrangler.toml');
    const afterConfig = experimental_readRawConfig({
      config: configPath,
    }).rawConfig;
    // Read real before/after routing rules; substitute only the isolated fixture code/assets.
    const beforeConfigPath = path.join(fixture, 'before-source.toml');
    writeFileSync(
      beforeConfigPath,
      readBefore('packages/public-api/wrangler.toml')
    );
    const beforeConfig = experimental_readRawConfig({
      config: beforeConfigPath,
    }).rawConfig;
    for (const [label, config] of [
      ['before', beforeConfig],
      ['after', afterConfig],
    ]) {
      const configFile = path.join(fixture, `${label}.json`);
      writeFileSync(
        configFile,
        JSON.stringify({
          name: 'aglit-asset-cost-fixture',
          main: 'worker.js',
          compatibility_date: '2024-09-23',
          assets: {
            directory: 'public',
            binding: 'ASSETS',
            not_found_handling: config.assets.not_found_handling,
            run_worker_first: config.assets.run_worker_first,
          },
        })
      );
      const worker = await unstable_dev(path.join(fixture, 'worker.js'), {
        config: configFile,
        local: true,
        port: 0,
        inspectorPort: 0,
        logLevel: 'error',
        experimental: {
          disableExperimentalWarning: true,
          disableDevRegistry: true,
          watch: false,
        },
      });
      try {
        let staticWorkerInvocations = 0;
        for (let i = 0; i < 20; i++) {
          const response = await worker.fetch('/assets/app-123.js');
          assert.equal(response.status, 200);
          assert.equal(await response.text(), 'export const app = true;');
          if (response.headers.has('x-benchmark-worker'))
            staticWorkerInvocations++;
          assert.equal(
            response.headers.get('x-content-type-options'),
            'nosniff'
          );
          assert.equal(
            response.headers.get('cross-origin-resource-policy'),
            'same-origin'
          );
        }
        for (const url of [
          '/api/private',
          '/remote-access/api/notification-assets/private',
          '/employees/private/chat',
          '/unknown',
        ]) {
          const response = await worker.fetch(url, {
            headers: { accept: 'text/html', 'sec-fetch-mode': 'navigate' },
          });
          assert.equal(response.status, 401);
          assert.equal(response.headers.get('x-benchmark-worker'), '1');
          await response.text();
        }
        const favicon = await worker.fetch('/favicon.png');
        assert.equal(favicon.status, 200);
        await favicon.text();
        results[label] = {
          staticRequests: 20,
          staticWorkerInvocations,
          protectedRouteChecks: 4,
        };
      } finally {
        await worker.stop();
      }
    }
    assert.equal(results.before.staticWorkerInvocations, 20);
    assert.equal(results.after.staticWorkerInvocations, 0);
    return results;
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}
(async () => {
  const report = {
    base,
    inventory: await measureInventory(),
    assets: await measureAssetRouting(),
    limitations:
      'Controlled local HTTP and Cloudflare runtime measurements. No production deployment, traffic attribution, or measured invoice savings.',
  };
  console.log(JSON.stringify(report, null, 2));
  if (process.env.AGLIT_BENCH_REPORT)
    writeFileSync(
      process.env.AGLIT_BENCH_REPORT,
      JSON.stringify(report, null, 2) + '\n'
    );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
