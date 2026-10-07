const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

// Exercise the real transport without starting DI, a desktop app, or Chrome.
const filename = path.join(__dirname, 'chrome-extension-service.ts');
const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
  fileName: filename,
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    experimentalDecorators: true,
  },
  reportDiagnostics: true,
});
assert.equal(compiled.diagnostics.length, 0);
const loaded = { exports: {} };
vm.runInNewContext(
  compiled.outputText,
  {
    module: loaded,
    exports: loaded.exports,
    Buffer,
    process,
    setTimeout,
    clearTimeout,
    console: { log() {}, warn() {} },
    require(name) {
      if (name === 'tsyringe') return { singleton: () => value => value };
      if (name.startsWith('.')) return {};
      return require(name);
    },
  },
  { filename }
);
const { ChromeExtensionService } = loaded.exports;

function service(port) {
  const instance = Object.create(ChromeExtensionService.prototype);
  instance.discoverConnectedNativeHostPort = async persist => {
    assert.equal(persist, false);
    return port;
  };
  for (const method of [
    'resolveNativeHostPort',
    'recoverNativeHostPort',
    'ensureNativeHostInstalled',
    'clearNativeHostPortFile',
    'refreshAvailability',
  ]) {
    instance[method] = () => {
      throw new Error(`Unexpected diagnostic side effect: ${method}`);
    };
  }
  instance.ensureSharedSecret = () => 'test-only';
  instance.nativeMessageMaxAttempts = 2;
  instance.isSafeNativeMessageRetry = () => true;
  return instance;
}

async function withHost(handler, run) {
  const host = http.createServer(handler);
  await new Promise(resolve => host.listen(0, '127.0.0.1', resolve));
  try {
    await run(host.address().port);
  } finally {
    host.closeAllConnections();
    await new Promise(resolve => host.close(resolve));
  }
}

test('running Chrome blocks bootstrap before spawn even with a destination URL', async () => {
  for (const preferredUrl of [undefined, 'https://console.aglit.app/']) {
    const instance = Object.create(ChromeExtensionService.prototype);
    instance.isChromeInstalled = async () => true;
    instance.resolvePreferredProfileDirectoryForExtension = () => 'Default';
    instance.isChromeProcessRunning = async () => true;
    instance.lastChromeWindowBootstrapAttemptMs = 0;
    instance.chromeWindowBootstrapCooldownMs = 0;
    let spawns = 0;
    instance.spawnOwnedChrome = () => {
      spawns++;
      return { unref() {} };
    };
    instance.sleep = async () => {};
    const result = await instance.bootstrapChromeWindowForExtensionOnce('test', preferredUrl);
    assert.equal(spawns, 0, `No process may launch for ${preferredUrl}`);
    assert.equal(result, false);
  }
});

test('an unverified extension profile blocks bootstrap before spawn', async () => {
  const instance = Object.create(ChromeExtensionService.prototype);
  instance.isChromeInstalled = async () => true;
  instance.resolvePreferredProfileDirectoryForExtension = () => null;
  instance.isChromeProcessRunning = async () => false;
  instance.spawnOwnedChrome = () => {
    assert.fail('An unverified extension profile must not launch Chrome');
  };
  assert.equal(
    await instance.bootstrapChromeWindowForExtensionOnce('test', 'https://console.aglit.app/'),
    false
  );
});

test('missing host reports its cause without bootstrap or reinstall', async () => {
  const result = await service(null).getExtensionStatus({ readOnly: true });
  assert.equal(result.connected, false);
  assert.match(result.connectionError, /Native host unavailable/);
});

test('read-only discovery keeps authenticated owner selection without persisting a port', async () => {
  const instance = Object.create(ChromeExtensionService.prototype);
  instance.getExpectedUserDataPathForHost = () => '/expected-owner';
  instance.getExpectedRuntimeNodePathForHost = () => '/expected-runtime';
  instance.buildNativeHostCandidatePorts = () => [49305];
  instance.probeNativeHostPortDetailed = async () => ({
    ok: true,
    userDataPath: '/expected-owner',
  });
  instance.isNativeHostPortConnected = async () => true;
  instance.chooseConnectedNativeHostMatch = (matches, owner, runtime) => {
    assert.equal(owner, '/expected-owner');
    assert.equal(runtime, '/expected-runtime');
    return matches[0];
  };
  instance.getNativeHostPortFilePath = () => '/unused';
  instance.persistNativeHostPort = () => {
    throw new Error('Unexpected port write');
  };
  assert.equal(await instance.discoverConnectedNativeHostPort(false), 49305);
});

test('ordinary status retains existing recovery behavior', async () => {
  const instance = service(null);
  let recoveries = 0;
  instance.resolveNativeHostPort = async () => null;
  instance.recoverNativeHostPort = async () => {
    recoveries++;
    return null;
  };
  instance.logAvailabilityFailure = () => {};
  instance.getNativeHostDebugInfo = () => ({});
  const result = await instance.getExtensionStatus();
  assert.equal(result.connected, false);
  assert.equal(recoveries, 1);
});

test('live status proves connection when an older host omits version', async () => {
  await withHost(
    (_request, response) => response.end(JSON.stringify({ ok: true })),
    async port => {
      const result = await service(port).getExtensionStatus({ readOnly: true });
      assert.equal(result.connected, true);
      assert.equal(result.extensionVersion, null);
    }
  );
});

test('rejected status preserves the host error', async () => {
  await withHost(
    (_request, response) =>
      response.end(JSON.stringify({ ok: false, error: 'Extension disconnected' })),
    async port => {
      const result = await service(port).getExtensionStatus({ readOnly: true });
      assert.equal(result.connected, false);
      assert.equal(result.connectionError, 'Extension disconnected');
    }
  );
});

test('connection-closed status does not enter recovery', async () => {
  const instance = service(null);
  instance.recoverFromNativeConnectionClosed = () => {
    throw new Error('Unexpected retry');
  };
  await withHost(
    (_request, response) =>
      response.end(JSON.stringify({ error: 'Native extension connection closed' })),
    async port => {
      instance.discoverConnectedNativeHostPort = async () => port;
      const result = await instance.getExtensionStatus({ readOnly: true });
      assert.equal(result.connected, false);
      assert.equal(result.connectionError, 'Native extension connection closed');
    }
  );
});

test('timeout ends a read-only probe without repair or retry', async () => {
  await withHost(
    () => {},
    async port => {
      await assert.rejects(
        service(port).sendNativeMessage({ type: 'status' }, 25, 0, false),
        /timeout/
      );
    }
  );
});

test('refused connection ends a read-only probe without reinstall', async () => {
  let closedPort;
  await withHost(
    () => {},
    async port => {
      closedPort = port;
    }
  );
  const result = await service(closedPort).getExtensionStatus({
    readOnly: true,
  });
  assert.equal(result.connected, false);
  assert.match(result.connectionError, /ECONNREFUSED/);
});
