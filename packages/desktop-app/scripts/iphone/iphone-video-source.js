const { spawn } = require('child_process');
const path = require('path');
const { PassThrough } = require('stream');

// Internal source; authorize the registration before resolving its UDID.
const sources = new Map();
const HEADER_BYTES = 16;
const MAX_PAYLOAD = 16 * 1024 * 1024;
const FIRST_FRAME_MS = 45_000;
const MAX_RESTARTS = 4;

// Provision only on the USB host after verifying the physical phone. A remote
// request can supply the registered UDID, never a capture UID or binding.
function captureDeviceForUdid(udid) {
  const raw = process.env.AGLIT_IOS_VIDEO_CAPTURE_BINDINGS_JSON;
  if (!raw) return null;
  let bindings;
  try {
    bindings = JSON.parse(raw);
  } catch {
    throw new Error('Invalid host iPhone capture bindings');
  }
  if (!bindings || typeof bindings !== 'object' || Array.isArray(bindings)) {
    throw new Error('Invalid host iPhone capture bindings');
  }
  const normalized = new Map();
  const usedCaptureIds = new Set();
  for (const [deviceUdid, captureId] of Object.entries(bindings)) {
    const key = deviceUdid.replaceAll('-', '').toLowerCase();
    if (
      !/^[0-9a-f]+$/.test(key) ||
      ![24, 40].includes(key.length) ||
      typeof captureId !== 'string' ||
      !captureId.trim() ||
      captureId.length > 512 ||
      /[\u0000-\u001f\u007f]/.test(captureId) ||
      normalized.has(key) ||
      usedCaptureIds.has(captureId)
    ) {
      throw new Error('Invalid or ambiguous host iPhone capture binding');
    }
    normalized.set(key, captureId);
    usedCaptureIds.add(captureId);
  }
  const captureId = normalized.get(udid.replaceAll('-', '').toLowerCase());
  if (!captureId) throw new Error('Missing host iPhone capture binding for registered UDID');
  return captureId;
}

function openIphoneVideoStream({ udid, signal } = {}) {
  if (
    typeof udid !== 'string' ||
    !/^[0-9a-fA-F-]+$/.test(udid) ||
    ![24, 40].includes(udid.replaceAll('-', '').length)
  ) {
    throw new Error('Continuous iPhone video requires an exact UDID');
  }
  const captureDeviceId = captureDeviceForUdid(udid);
  const key = udid.replaceAll('-', '').toLowerCase();
  const stream = new PassThrough({ highWaterMark: 512 * 1024 });
  if (signal?.aborted) {
    stream.destroy();
    return stream;
  }
  let source = sources.get(key);
  if (!source) {
    source = {
      key,
      udid,
      captureDeviceId,
      child: null,
      clients: new Set(),
      config: null,
      pending: Buffer.alloc(0),
      restartTimer: null,
      frameTimer: null,
      stopTimer: null,
      failures: 0,
    };
    sources.set(key, source);
  }
  const client = { stream, blocked: false, needsKey: true };
  source.clients.add(client);
  clearTimeout(source.stopTimer);
  source.stopTimer = null;
  const abort = () => stream.destroy();
  signal?.addEventListener('abort', abort, { once: true });
  stream.once('close', () => {
    signal?.removeEventListener('abort', abort);
    source.clients.delete(client);
    if (source.clients.size === 0) stopSource(source);
  });
  stream.on('drain', () => {
    client.blocked = false;
  });
  if (!source.child && !source.restartTimer) startSource(source);
  return stream;
}

function stopSource(source) {
  clearTimeout(source.restartTimer);
  clearTimeout(source.frameTimer);
  source.restartTimer = null;
  if (!source.child) {
    if (sources.get(source.key) === source) sources.delete(source.key);
    return;
  }
  const child = source.child;
  child.stdin.end();
  // The launcher relays EOF to its exact capture app. Force-killing the
  // launcher also closes that private socket, ending app capture on disconnect.
  // Do not kill if a new viewer reattached before this timer fires.
  clearTimeout(source.stopTimer);
  // Keep USB capture warm across WebRTC renegotiation. A 1.5s kill made every
  // viewer reconnect respawn the capture app, which then only emitted config
  // before the next abort.
  source.stopTimer = setTimeout(() => {
    if (source.clients.size > 0) return;
    if (source.child === child) child.kill('SIGKILL');
  }, 30_000);
  source.stopTimer.unref?.();
}

function armFrameDeadline(source, child) {
  clearTimeout(source.frameTimer);
  source.frameTimer = setTimeout(() => {
    if (source.child === child) child.kill('SIGKILL');
  }, FIRST_FRAME_MS);
  source.frameTimer.unref?.();
}

function distribute(source, packet) {
  const kind = packet[4];
  if (kind === 1) {
    let config;
    try {
      config = JSON.parse(packet.subarray(HEADER_BYTES).toString('utf8'));
    } catch {
      throw new Error('Invalid native iPhone video configuration');
    }
    if (
      !/^avc1\.[0-9a-f]{6}$/i.test(config.codec || '') ||
      !Number.isInteger(config.codedWidth) ||
      config.codedWidth <= 0 ||
      config.codedWidth > 8192 ||
      !Number.isInteger(config.codedHeight) ||
      config.codedHeight <= 0 ||
      config.codedHeight > 8192
    ) {
      throw new Error('Unsupported native iPhone video configuration');
    }
    source.config = packet;
    for (const client of source.clients) {
      if (client.blocked) continue;
      if (!client.stream.write(packet)) client.blocked = true;
    }
    return;
  }
  if (kind === 5) throw new Error(packet.subarray(HEADER_BYTES).toString('utf8').slice(0, 1000));
  if (kind === 4) return;
  if (!source.config) throw new Error('Native iPhone video arrived before configuration');
  if (kind === 2) source.failures = 0;
  for (const client of source.clients) {
    if (client.blocked) {
      client.needsKey = true;
      continue;
    }
    if (client.needsKey && kind !== 2) continue;
    const bytes = kind === 2 ? Buffer.concat([source.config, packet]) : packet;
    client.needsKey = false;
    if (!client.stream.write(bytes)) {
      client.blocked = true;
      client.needsKey = true;
    }
  }
}

function startSource(source) {
  if (source.child || source.clients.size === 0) return;
  source.config = null;
  source.pending = Buffer.alloc(0);
  for (const client of source.clients) client.needsKey = true;
  const binary =
    process.env.AGLIT_IOS_VIDEO_CAPTURE_BINARY || path.join(__dirname, 'iphone-video-capture');
  const args = ['--udid', source.udid, '--fps', '30'];
  if (source.captureDeviceId) args.push('--capture-device-id', source.captureDeviceId);
  const child = spawn(binary, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  source.child = child;
  let failure = null;
  let stderr = '';
  let stdoutBytes = 0;
  try {
    require('fs').appendFileSync(
      '/tmp/iphone-video-source.log',
      `${new Date().toISOString()} spawn pid=${child.pid} args=${args.join(' ')}\n`
    );
  } catch {
    /* ignore host log failures */
  }
  child.stderr.on('data', chunk => {
    stderr = (stderr + String(chunk)).slice(-2000);
  });
  child.stdin.on('error', () => {});
  child.once('error', error => {
    failure = error;
  });
  child.stdout.on('data', chunk => {
    stdoutBytes += chunk.length;
    if (failure) return;
    try {
      source.pending = Buffer.concat([source.pending, chunk]);
      while (source.pending.length >= HEADER_BYTES) {
        const length = source.pending.readUInt32BE(0);
        const kind = source.pending[4];
        if (
          length > MAX_PAYLOAD ||
          source.pending[5] !== 1 ||
          source.pending.readUInt16BE(6) !== 0 ||
          kind < 1 ||
          kind > 5 ||
          (kind === 4 && length !== 0)
        )
          throw new Error('Invalid native iPhone video packet');
        if (source.pending.length < HEADER_BYTES + length) break;
        const packet = source.pending.subarray(0, HEADER_BYTES + length);
        source.pending = source.pending.subarray(HEADER_BYTES + length);
        distribute(source, packet);
        if (kind === 2 || kind === 3) armFrameDeadline(source, child);
      }
    } catch (error) {
      failure = error;
      child.kill('SIGKILL');
    }
  });
  child.once('close', (code, signal) => {
    try {
      require('fs').appendFileSync(
        '/tmp/iphone-video-source.log',
        `${new Date().toISOString()} close pid=${child.pid} code=${code} signal=${signal} stdoutBytes=${stdoutBytes} stderr=${stderr.trim()}\n`
      );
    } catch {
      /* ignore host log failures */
    }
    if (source.child !== child) return;
    source.child = null;
    clearTimeout(source.stopTimer);
    clearTimeout(source.frameTimer);
    source.pending = Buffer.alloc(0);
    if (source.clients.size === 0) {
      if (sources.get(source.key) === source) sources.delete(source.key);
      return;
    }
    source.failures += 1;
    if (source.failures > MAX_RESTARTS || failure?.code === 'ENOENT') {
      const error =
        failure ||
        new Error(`iPhone video source unavailable (${signal || code}): ${stderr.trim()}`);
      for (const { stream } of source.clients) stream.destroy(error);
      return;
    }
    // Same UDID and downstream stream; never restart Chrome/Appium, select a
    // different phone, or substitute screenshot polling during USB recovery.
    source.restartTimer = setTimeout(
      () => {
        source.restartTimer = null;
        startSource(source);
      },
      Math.min(2000, 250 * 2 ** (source.failures - 1))
    );
    source.restartTimer.unref?.();
  });
  armFrameDeadline(source, child);
}

module.exports = { openIphoneVideoStream };
