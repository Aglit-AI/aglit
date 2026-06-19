#!/usr/bin/env node

/**
 * Host-side bridge for a USB-connected iPhone.
 *
 * This script is intended to run on the physical macOS host that owns the USB
 * device. A Tart guest can then call it over the host-only network instead of
 * trying to access the iPhone through VM USB passthrough.
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { URL } = require('node:url');

const DEFAULT_PORT = 51873;
const bindHost = process.env.AGLIT_HOST_IOS_BRIDGE_BIND || '127.0.0.1';
const port = Number.parseInt(process.env.AGLIT_HOST_IOS_BRIDGE_PORT || `${DEFAULT_PORT}`, 10);
const token = process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN || '';

const isLoopbackBind = ['127.0.0.1', '::1', 'localhost'].includes(bindHost);
if (!isLoopbackBind && !token) {
  console.error(
    '[host-ios-device-bridge] Refusing to bind outside loopback without AGLIT_HOST_IOS_BRIDGE_TOKEN.'
  );
  process.exit(1);
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', chunk => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });
}

function pipeToFile(req, outputPath, maxBytes = 512 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const output = fs.createWriteStream(outputPath, { flags: 'wx' });
    req.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        output.destroy();
        req.destroy(new Error('Upload too large'));
      }
    });
    req.on('error', reject);
    output.on('error', reject);
    output.on('finish', () => resolve(bytes));
    req.pipe(output);
  });
}

function commandExists(command) {
  const result = spawnFileSync('/usr/bin/env', ['bash', '-lc', `command -v ${command}`]);
  return result.code === 0;
}

function spawnFileSync(command, args, options = {}) {
  const result = require('node:child_process').spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
    ...options,
  });
  return {
    code: result.status ?? 1,
    stdout: result.stdout || '',
    stderr: result.stderr || result.error?.message || '',
  };
}

function run(command, args, options = {}) {
  return new Promise(resolve => {
    const child = spawn(command, args, {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
      ...options,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', chunk => {
      stdout += chunk.toString();
    });
    child.stderr?.on('data', chunk => {
      stderr += chunk.toString();
    });
    child.on('error', error => {
      resolve({ code: 1, stdout, stderr: error.message });
    });
    child.on('close', code => {
      resolve({ code: code ?? 0, stdout, stderr });
    });
  });
}

async function readDeviceKey(udid, key) {
  const result = await run('/opt/homebrew/bin/ideviceinfo', ['-u', udid, '-k', key]);
  if (result.code !== 0) {
    return null;
  }
  return result.stdout.trim() || null;
}

async function listDevices() {
  const ideviceId = fs.existsSync('/opt/homebrew/bin/idevice_id')
    ? '/opt/homebrew/bin/idevice_id'
    : 'idevice_id';
  const result = await run(ideviceId, ['-l']);
  if (result.code !== 0) {
    return {
      ok: false,
      error: result.stderr.trim() || 'idevice_id failed',
      devices: [],
    };
  }

  const udids = result.stdout
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);

  const devices = [];
  for (const udid of udids) {
    devices.push({
      udid,
      name: await readDeviceKey(udid, 'DeviceName'),
      productType: await readDeviceKey(udid, 'ProductType'),
      productVersion: await readDeviceKey(udid, 'ProductVersion'),
      trustedHostAttached: await readDeviceKey(udid, 'TrustedHostAttached'),
      passwordProtected: await readDeviceKey(udid, 'PasswordProtected'),
      developerStatus: await readDeviceKey(udid, 'DeveloperStatus'),
    });
  }

  return { ok: true, devices };
}

async function getCapabilities() {
  const devicectl = await run('/usr/bin/xcrun', ['-f', 'devicectl']);
  return {
    enumerate: commandExists('/opt/homebrew/bin/idevice_id') || commandExists('idevice_id'),
    screenshot:
      commandExists('/opt/homebrew/bin/idevicescreenshot') || commandExists('idevicescreenshot'),
    xcodeDevicectl: devicectl.code === 0,
    install: devicectl.code === 0,
    launch: devicectl.code === 0,
    interactiveControl: false,
    interactiveControlRequires: 'WebDriverAgent/Appium or idb companion on the host',
  };
}

async function screenshot(payload) {
  const udid = payload.udid;
  if (!udid) {
    throw new Error('Missing udid');
  }
  const outputPath =
    payload.outputPath || path.join(os.tmpdir(), `aglit-iphone-${Date.now()}-screenshot.png`);
  const screenshotBin = fs.existsSync('/opt/homebrew/bin/idevicescreenshot')
    ? '/opt/homebrew/bin/idevicescreenshot'
    : 'idevicescreenshot';
  const result = await run(screenshotBin, ['-u', udid, outputPath]);
  if (result.code !== 0) {
    return {
      ok: false,
      error: result.stderr.trim() || result.stdout.trim() || 'idevicescreenshot failed',
      outputPath,
    };
  }
  return {
    ok: true,
    outputPath,
    pngBase64: fs.readFileSync(outputPath).toString('base64'),
  };
}

async function installApp(payload) {
  const { udid, appPath } = payload;
  if (!udid) throw new Error('Missing udid');
  if (!appPath) throw new Error('Missing appPath');
  if (!fs.existsSync(appPath)) throw new Error(`App path does not exist on host: ${appPath}`);
  const result = await run('/usr/bin/xcrun', [
    'devicectl',
    'device',
    'install',
    'app',
    '--device',
    udid,
    appPath,
  ]);
  return {
    ok: result.code === 0,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

async function installUploadedApp(req, url) {
  const udid = url.searchParams.get('udid');
  const bundleName = url.searchParams.get('bundleName') || 'AglitAI.app';
  if (!udid) {
    throw new Error('Missing udid');
  }
  if (!bundleName.endsWith('.app') || bundleName.includes('/')) {
    throw new Error('Invalid bundleName');
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-ios-install-'));
  const archivePath = path.join(workDir, 'app.tgz');
  await pipeToFile(req, archivePath);

  const unpackResult = await run('/usr/bin/tar', ['-xzf', archivePath, '-C', workDir]);
  if (unpackResult.code !== 0) {
    return {
      ok: false,
      error: unpackResult.stderr.trim() || 'Failed to unpack uploaded app archive',
    };
  }

  const appPath = path.join(workDir, bundleName);
  if (!fs.existsSync(appPath)) {
    return {
      ok: false,
      error: `Uploaded archive did not contain ${bundleName}`,
    };
  }

  return await installApp({ udid, appPath });
}

async function launchApp(payload) {
  const { udid, bundleId } = payload;
  if (!udid) throw new Error('Missing udid');
  if (!bundleId) throw new Error('Missing bundleId');
  const result = await run('/usr/bin/xcrun', [
    'devicectl',
    'device',
    'process',
    'launch',
    '--device',
    udid,
    bundleId,
  ]);
  return {
    ok: result.code === 0,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function checkAuth(req) {
  if (!token) {
    return true;
  }
  const auth = req.headers.authorization || '';
  const headerToken = req.headers['x-aglit-ios-bridge-token'] || '';
  return auth === `Bearer ${token}` || headerToken === token;
}

function mcpManifest() {
  return {
    name: 'aglit-host-ios-device',
    transport: 'http-json',
    resources: ['iphone://devices', 'iphone://screen/current'],
    tools: [
      'iphone_list_devices',
      'iphone_get_status',
      'iphone_take_screenshot',
      'iphone_install_app',
      'iphone_launch_app',
    ],
    notes: [
      'This bridge should run on the physical host that owns the USB iPhone.',
      'Interactive touch/type control should be layered through WebDriverAgent/Appium or idb.',
      'Expose to a VM only on a host-only interface and with AGLIT_HOST_IOS_BRIDGE_TOKEN set.',
    ],
  };
}

const server = http.createServer(async (req, res) => {
  try {
    if (!checkAuth(req)) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }

    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/mcp/manifest') {
      sendJson(res, 200, mcpManifest());
      return;
    }
    if (req.method === 'GET' && url.pathname === '/devices') {
      sendJson(res, 200, await listDevices());
      return;
    }
    if (req.method === 'GET' && url.pathname === '/status') {
      sendJson(res, 200, {
        ok: true,
        bindHost,
        port,
        capabilities: await getCapabilities(),
        devices: (await listDevices()).devices,
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/screenshot') {
      sendJson(res, 200, await screenshot(await readJson(req)));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/install') {
      sendJson(res, 200, await installApp(await readJson(req)));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/install-archive') {
      sendJson(res, 200, await installUploadedApp(req, url));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/launch') {
      sendJson(res, 200, await launchApp(await readJson(req)));
      return;
    }

    sendJson(res, 404, { ok: false, error: `No route for ${req.method} ${url.pathname}` });
  } catch (error) {
    sendJson(res, 500, { ok: false, error: error.message || String(error) });
  }
});

server.listen(port, bindHost, () => {
  console.log(`[host-ios-device-bridge] Listening on http://${bindHost}:${port}`);
  if (token) {
    console.log('[host-ios-device-bridge] Token authentication enabled.');
  }
});
