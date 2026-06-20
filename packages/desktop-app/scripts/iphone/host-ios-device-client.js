#!/usr/bin/env node

/**
 * VM-side client for a host-connected iPhone bridge.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const bridgeUrl = (
  process.env.AGLIT_HOST_IOS_DEVICE_BRIDGE_URL || 'http://192.168.64.1:51873'
).replace(/\/$/, '');
const token = process.env.AGLIT_HOST_IOS_BRIDGE_TOKEN || '';
const command = process.argv[2] || 'status';
const args = process.argv.slice(3);

function headers(extra = {}) {
  return {
    ...extra,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

async function request(method, path, body) {
  const res = await fetch(`${bridgeUrl}${path}`, {
    method,
    headers: headers(body ? { 'content-type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { ok: false, error: text };
  }
  if (!res.ok) {
    throw new Error(payload.error || `Bridge returned HTTP ${res.status}`);
  }
  return payload;
}

async function uploadFile(pathname, filePath) {
  const res = await fetch(`${bridgeUrl}${pathname}`, {
    method: 'POST',
    headers: headers({ 'content-type': 'application/gzip' }),
    body: fs.readFileSync(filePath),
  });
  const text = await res.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { ok: false, error: text };
  }
  if (!res.ok) {
    throw new Error(payload.error || `Bridge returned HTTP ${res.status}`);
  }
  return payload;
}

function print(payload) {
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

async function main() {
  if (command === 'health') {
    print(await request('GET', '/health'));
    return;
  }
  if (command === 'status') {
    print(await request('GET', '/status'));
    return;
  }
  if (command === 'devices') {
    print(await request('GET', '/devices'));
    return;
  }
  if (command === 'mcp-manifest') {
    print(await request('GET', '/mcp/manifest'));
    return;
  }
  if (command === 'screenshot') {
    const [udid, outputPath] = args;
    const payload = await request('POST', '/screenshot', { udid });
    if (payload.ok && payload.pngBase64 && outputPath) {
      fs.writeFileSync(outputPath, Buffer.from(payload.pngBase64, 'base64'));
      delete payload.pngBase64;
      payload.outputPath = outputPath;
    }
    print(payload);
    return;
  }
  if (command === 'stream') {
    const [udid, fps = '2'] = args;
    if (!udid) {
      throw new Error('Usage: stream <udid> [fps]');
    }
    print({
      ok: true,
      streamType: 'mjpeg',
      streamUrl: `${bridgeUrl}/stream.mjpeg?udid=${encodeURIComponent(udid)}&fps=${encodeURIComponent(fps)}`,
      controlUrl: `${bridgeUrl}/control?udid=${encodeURIComponent(udid)}&fps=${encodeURIComponent(fps)}`,
    });
    return;
  }
  if (command === 'install') {
    const [udid, appPath] = args;
    print(await request('POST', '/install', { udid, appPath }));
    return;
  }
  if (command === 'install-local') {
    const [udid, appPath] = args;
    if (!udid || !appPath) {
      throw new Error('Usage: install-local <udid> <vm-app-path>');
    }
    const stat = fs.statSync(appPath);
    if (!stat.isDirectory() || !appPath.endsWith('.app')) {
      throw new Error(`Expected a .app directory, got ${appPath}`);
    }
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-ios-app-'));
    const archivePath = path.join(tempDir, 'app.tgz');
    const bundleName = path.basename(appPath);
    const tarResult = spawnSync('/usr/bin/tar', [
      '-czf',
      archivePath,
      '-C',
      path.dirname(appPath),
      bundleName,
    ]);
    if (tarResult.status !== 0) {
      throw new Error('Failed to archive .app directory');
    }
    print(
      await uploadFile(
        `/install-archive?udid=${encodeURIComponent(udid)}&bundleName=${encodeURIComponent(
          bundleName
        )}`,
        archivePath
      )
    );
    return;
  }
  if (command === 'launch') {
    const [udid, bundleId = 'ai.aglit.mobile'] = args;
    print(await request('POST', '/launch', { udid, bundleId }));
    return;
  }
  if (command === 'mobile-action') {
    const [udid, action, ...rest] = args;
    if (!udid || !action) {
      throw new Error('Usage: mobile-action <udid> <action> [...args]');
    }
    if (action === 'tap') {
      const [x, y] = rest;
      print(await request('POST', '/mobile-action', { udid, action, x, y }));
      return;
    }
    if (action === 'type') {
      print(await request('POST', '/mobile-action', { udid, action, text: rest.join(' ') }));
      return;
    }
    if (action === 'drag' || action === 'swipe') {
      const [startX, startY, endX, endY] = rest;
      print(
        await request('POST', '/mobile-action', {
          udid,
          action,
          startX,
          startY,
          endX,
          endY,
        })
      );
      return;
    }
    if (action === 'press') {
      const [button = 'home'] = rest;
      print(await request('POST', '/mobile-action', { udid, action, button }));
      return;
    }
    if (action === 'unlock' || action === 'unlock-passcode') {
      const [passcode = ''] = rest;
      print(await request('POST', '/mobile-action', { udid, action, passcode }));
      return;
    }
    print(await request('POST', '/mobile-action', { udid, action }));
    return;
  }

  console.error(`Unknown command: ${command}`);
  console.error(
    'Usage: host-ios-device-client.js health|status|devices|mcp-manifest|screenshot <udid> [out.png]|stream <udid> [fps]|install <udid> <host-app-path>|install-local <udid> <vm-app-path>|launch <udid> [bundleId]|mobile-action <udid> <action> [...args]'
  );
  process.exit(1);
}

main().catch(error => {
  console.error(`[host-ios-device-client] ${error.message || error}`);
  process.exit(1);
});
