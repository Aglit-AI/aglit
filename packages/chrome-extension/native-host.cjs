#!/usr/bin/env node
'use strict';

// Chrome native messaging only. No HTTP server, browser automation or credential logging.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');

const MAX_BYTES = 262144;
const args = process.argv.slice(2);
const configIndex = args.indexOf('--config');
const configPath = configIndex >= 0 ? args[configIndex + 1] : null;
const extensionIndex = args.indexOf('--extension-id');
const configuredExtensionId = extensionIndex >= 0 ? args[extensionIndex + 1] : null;
const origin = args.find(arg => arg.startsWith('chrome-extension://'));
const publicStoreId = require('./store-identity.json').extensionId;
if (!configPath || !path.isAbsolute(configPath) || typeof configuredExtensionId !== 'string' || !/^[a-p]{32}$/.test(configuredExtensionId) ||
    ![configuredExtensionId, publicStoreId].some(id => origin === `chrome-extension://${id}/`)) process.exit(1);
const extensionId = origin.slice('chrome-extension://'.length, -1);
let input = Buffer.alloc(0);
let socket = null;
let handshake = null;
let retry = null;
let stopped = false;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function stop() {
  if (stopped) return;
  stopped = true;
  clearTimeout(retry);
  socket?.destroy();
  process.stdin.pause();
  process.exit(0);
}

function send(message) {
  if (stopped) return;
  const body = Buffer.from(JSON.stringify(message), 'utf8');
  if (body.length > MAX_BYTES || process.stdout.writableLength > MAX_BYTES * 2) { stop(); return; }
  const length = Buffer.alloc(4);
  length.writeUInt32LE(body.length);
  process.stdout.write(Buffer.concat([length, body]));
}

function schedule() {
  if (stopped || retry) return;
  retry = setTimeout(() => { retry = null; connect(); }, 1000);
}

function connect() {
  if (stopped || socket || !handshake) return;
  let config;
  try {
    const stat = fs.lstatSync(configPath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096 ||
        (process.platform !== 'win32' && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()))) throw new Error('Invalid config');
    config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    if (!record(config) || Object.keys(config).some(key => !['version', 'pid', 'address', 'secret'].includes(key)) ||
        config.version !== 1 || !Number.isSafeInteger(config.pid) || config.pid <= 0 ||
        typeof config.secret !== 'string' || !/^[0-9a-f]{64}$/.test(config.secret) ||
        typeof config.address !== 'string' ||
        (process.platform === 'win32'
          ? !/^\\\\\.\\pipe\\aglit-fido-[0-9a-f-]{36}$/.test(config.address)
          : !path.isAbsolute(config.address))) throw new Error('Invalid config');
  } catch { schedule(); return; }
  const nextSocket = net.createConnection(config.address);
  socket = nextSocket;
  let buffered = Buffer.alloc(0);
  nextSocket.on('connect', () => {
    nextSocket.write(JSON.stringify({ ...handshake, secret: config.secret }) + '\n');
  });
  nextSocket.on('data', chunk => {
    if (buffered.length + chunk.length > MAX_BYTES) { stop(); return; }
    buffered = Buffer.concat([buffered, chunk]);
    let newline;
    while ((newline = buffered.indexOf(10)) >= 0) {
      let message;
      try { message = JSON.parse(buffered.subarray(0, newline).toString('utf8')); }
      catch { stop(); return; }
      buffered = buffered.subarray(newline + 1);
      if (!record(message) || !['ready', 'observe', 'attach', 'heartbeat', 'complete', 'detach', 'focus-tab'].includes(message.type)) { stop(); return; }
      send(message);
    }
  });
  nextSocket.on('error', () => nextSocket.destroy());
  nextSocket.on('close', () => {
    if (socket !== nextSocket) return;
    socket = null;
    send({ type: 'disconnected' });
    schedule();
  });
}

function receive(message) {
  if (!record(message)) { stop(); return; }
  if (!handshake) {
    if (Object.keys(message).some(key => !['type', 'version', 'extensionId', 'extensionVersion', 'supported', 'observationProtocol', 'focusProtocol'].includes(key)) ||
        message.type !== 'hello' || message.version !== 1 || origin !== `chrome-extension://${message.extensionId}/` ||
        typeof message.extensionVersion !== 'string' || !/^\d+(\.\d+){2,3}$/.test(message.extensionVersion) || message.supported !== true ||
        (message.observationProtocol !== undefined && message.observationProtocol !== 1) ||
        (message.focusProtocol !== undefined && message.focusProtocol !== 1)) {
      stop(); return;
    }
    handshake = message;
    connect();
    return;
  }
  if (!['ack', 'observation', 'request', 'cancelled', 'detached'].includes(message.type)) { stop(); return; }
  if (message.type === 'observation' && (Object.keys(message).length !== 6 ||
      Object.keys(message).some(key => !['type', 'nonce', 'extensionId', 'extensionVersion', 'fileAccess', 'userScriptsAvailable'].includes(key)) ||
      typeof message.nonce !== 'string' || !/^[0-9a-f-]{36}$/.test(message.nonce) || message.extensionId !== extensionId ||
      typeof message.extensionVersion !== 'string' || !/^\d+(\.\d+){2,3}$/.test(message.extensionVersion) ||
      typeof message.fileAccess !== 'boolean' || typeof message.userScriptsAvailable !== 'boolean')) { stop(); return; }
  if (!socket || socket.destroyed || socket.connecting) return; // Never replay credentials after reconnect.
  const frame = JSON.stringify(message) + '\n';
  if (Buffer.byteLength(frame) > MAX_BYTES || socket.writableLength > MAX_BYTES * 2) { stop(); return; }
  socket.write(frame);
}

process.stdin.on('data', chunk => {
  if (input.length + chunk.length > MAX_BYTES + 4) { stop(); return; }
  input = Buffer.concat([input, chunk]);
  while (input.length >= 4) {
    const size = input.readUInt32LE(0);
    if (size === 0 || size > MAX_BYTES) { stop(); return; }
    if (input.length < size + 4) return;
    let message;
    try { message = JSON.parse(input.subarray(4, size + 4).toString('utf8')); }
    catch { stop(); return; }
    input = input.subarray(size + 4);
    receive(message);
  }
});
process.stdin.on('end', stop);
process.stdin.on('error', stop);
process.stdout.on('error', stop);
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
