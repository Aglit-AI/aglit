#!/usr/bin/env node
'use strict';
// Task-owned simulator-only endpoint; never starts/restarts the physical bridge.
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Ajv = require('ajv');
const simulator = require('../../packages/desktop-app/scripts/iphone/host-ios-simulators');
const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '../../packages/types/schema/device-adapter.openapi.yaml'), 'utf8'));
const validCommand = new Ajv({ strict: false }).compile(schema.components.schemas.DeviceAdapterCommand);
const args = process.argv.slice(2); const options = {};
for (let i = 0; i < args.length; i += 2) {
  if (!['--udid', '--runtime', '--host-device-id', '--port', '--token-env'].includes(args[i]) || !args[i + 1] || options[args[i]])
    throw Error('Expected --udid --runtime --host-device-id --port --token-env');
  options[args[i]] = args[i + 1];
}
const udid = options['--udid'], runtimeId = options['--runtime'], hostDeviceId = options['--host-device-id'];
const port = Number(options['--port']), tokenEnv = options['--token-env'];
if (!/^[A-F0-9]{8}(?:-[A-F0-9]{4}){3}-[A-F0-9]{12}$/.test(udid || '') ||
    !/^com\.apple\.CoreSimulator\.SimRuntime\.iOS-[0-9-]+$/.test(runtimeId || '') ||
    !hostDeviceId || !Number.isInteger(port) || port < 1024 || port > 65535 ||
    !/^AGLIT_DEVICE_ADAPTER_TOKEN_[A-Z0-9_]{1,64}$/.test(tokenEnv || '')) throw Error('Invalid simulator adapter binding');
const token = process.env[tokenEnv];
if (!token || token.length < 32 || token.length > 4096 || /[\r\n]/.test(token)) throw Error('Private adapter token required');
const authorized = req => {
  const actual = Buffer.from(req.headers.authorization || ''); const expected = Buffer.from('Bearer ' + token);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
};
const json = (res, status, value) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(value)); };
let activeInput = false;
const server = http.createServer(async (req, res) => {
  try {
    if (!authorized(req)) { json(res, 401, { error: 'Unauthorized' }); req.resume(); return; }
    const base = '/v1/devices/' + encodeURIComponent(udid) + '/';
    if (!req.url?.startsWith(base) || !['manifest', 'capture', 'input', 'video'].includes(req.url.slice(base.length))) {
      json(res, 404, { error: 'Device unavailable' }); req.resume(); return;
    }
    const operation = req.url.slice(base.length);
    const inventory = await simulator.listSimulators();
    const device = inventory.devices.find(d => d.udid === udid && d.runtimeId === runtimeId);
    if (!device) return json(res, 404, { error: 'Original simulator unavailable' });
    if (req.method === 'GET' && operation === 'manifest') return json(res, 200, {
      protocol: 'aglit-device-adapter-v1', nativeId: udid, hostDeviceId,
      display: { capture: 'image/png', video: 'none' },
      input: [...(device.capabilities.includes('pointer_input') ? ['tap', 'swipe'] : []),
        ...(device.capabilities.includes('text_input') ? ['text', 'key'] : []),
        ...(device.capabilities.includes('hardware_buttons') ? ['button'] : [])],
      buttons: device.capabilities.includes('hardware_buttons') ? ['home', 'lock', 'volume_up', 'volume_down']
        .map(id => ({ id, label: id.replace(/_/g, ' '), confirmationRequired: false })) : [],
    });
    if (req.method === 'GET' && operation === 'capture') {
      const frame = Buffer.from((await simulator.screenshot({ udid, runtimeId })).pngBase64, 'base64');
      res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }); return res.end(frame);
    }
    if (req.method === 'POST' && operation === 'input') {
      if (activeInput) { req.resume(); return json(res, 409, { error: 'Device input in progress' }); }
      activeInput = true;
      try {
        const chunks = []; let size = 0;
        for await (const chunk of req) { size += chunk.length; if (size > 128 * 1024) { json(res, 413, { error: 'Input too large' }); return; } chunks.push(chunk); }
        const command = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!validCommand(command)) return json(res, 422, { error: 'Invalid input command' });
        let payload = { udid, runtimeId };
        if (command.type === 'tap' || command.type === 'swipe') {
          const { type, ...geometry } = command; payload = { ...payload, action: type, ...geometry };
        } else if (command.type === 'text') payload = { ...payload, action: 'type', text: command.text };
        else if (command.type === 'key') payload = { ...payload, action: 'type', text: {
          enter: '\n', tab: '\t', backspace: '\uE003' }[command.key] };
        else payload = { ...payload, action: 'press', button: command.action.replace(/_/g, '-') };
        await simulator.action(payload);
        res.writeHead(204, { 'cache-control': 'no-store' }); return res.end();
      } finally { activeInput = false; }
    }
    json(res, operation === 'video' ? 422 : 405, { error: 'Operation unavailable' });
  } catch (error) { if (!res.headersSent) json(res, 409, { error: error instanceof Error ? error.message : 'Adapter unavailable' }); else res.destroy(); }
});
server.requestTimeout = 15000; server.headersTimeout = 10000;
server.listen(port, '127.0.0.1', () => console.log(JSON.stringify({ adapter: 'ios_simulator', hostDeviceId, nativeId: udid, port })));
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { server.closeAllConnections(); server.close(); });
