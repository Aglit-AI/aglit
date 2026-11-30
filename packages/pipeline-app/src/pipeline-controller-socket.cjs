'use strict';

const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { createControllerPeer } = require('./pipeline-controller-peer.cjs');
const { MAX_BYTES, MAX_PENDING_BYTES, randomUUID } = require('./pipeline-controller-protocol.cjs');

const HANDSHAKE_BYTES = 1024;
const HANDSHAKE_TIMEOUT_MS = 5000;
const hex256 = /^[a-f0-9]{64}$/;
const proof = (key, role, clientNonce, serverNonce, channel) => createHmac('sha256', key)
  .update(JSON.stringify(['pipeline-controller-socket-v1', role, clientNonce, serverNonce, channel]))
  .digest();
const matches = (value, expected) => typeof value === 'string' && hex256.test(value) &&
  timingSafeEqual(Buffer.from(value, 'hex'), expected);

function authenticateControllerSocket(socket, { key, server, dispatch }) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw Error('A profile-local Pipeline socket key is required');
  const endpoint = new EventEmitter();
  endpoint.connected = false;
  const disconnect = () => socket.destroy();
  endpoint.send = (message, callback) => {
    if (socket.destroyed || socket.writableLength > MAX_PENDING_BYTES) {
      callback(Error('Pipeline socket unavailable or busy'));
      return disconnect();
    }
    socket.write(JSON.stringify(message) + '\n', callback);
  };
  const write = message => endpoint.send(message, error => { if (error) disconnect(); });

  return new Promise((resolve, reject) => {
    let clientNonce = server ? undefined : randomBytes(32).toString('hex');
    let serverNonce, channel, peer;
    let fragments = [], length = 0;
    const timer = setTimeout(disconnect, HANDSHAKE_TIMEOUT_MS);
    timer.unref();

    function establish() {
      clearTimeout(timer);
      endpoint.connected = true;
      peer = createControllerPeer({ endpoint, channel, dispatch });
      resolve({ peer, disconnect });
    }

    function receive(frame) {
      if (peer) {
        endpoint.emit('message', frame);
        if (!peer.inspect().connected) disconnect();
        return;
      }
      if (server && clientNonce === undefined) {
        if (frame?.type !== 'hello' || typeof frame.nonce !== 'string' || !hex256.test(frame.nonce)) return disconnect();
        clientNonce = frame.nonce;
        serverNonce = randomBytes(32).toString('hex');
        channel = randomUUID();
        return write({ type: 'challenge', nonce: serverNonce, channel,
          proof: proof(key, 'server', clientNonce, serverNonce, channel).toString('hex') });
      }
      if (!server && serverNonce === undefined) {
        if (frame?.type !== 'challenge' || typeof frame.nonce !== 'string' || !hex256.test(frame.nonce) ||
            typeof frame.channel !== 'string' || !/^[a-f0-9-]{36}$/.test(frame.channel)) return disconnect();
        serverNonce = frame.nonce;
        channel = frame.channel;
        if (!matches(frame.proof, proof(key, 'server', clientNonce, serverNonce, channel))) return disconnect();
        return write({ type: 'authenticate', proof: proof(key, 'client', clientNonce, serverNonce, channel).toString('hex') });
      }
      if (server) {
        if (frame?.type !== 'authenticate' || !matches(frame.proof, proof(key, 'client', clientNonce, serverNonce, channel))) return disconnect();
        write({ type: 'authenticated' });
      } else if (frame?.type !== 'authenticated') return disconnect();
      establish();
    }

    let connectionError;
    socket.on('error', error => { connectionError = error; disconnect(); });
    socket.once('close', () => {
      clearTimeout(timer);
      if (!peer) return reject(connectionError ?? Error('Pipeline socket authentication did not complete'));
      endpoint.connected = false;
      endpoint.emit('disconnect');
    });
    socket.on('data', chunk => {
      let start = 0;
      while (start < chunk.length && !socket.destroyed) {
        const newline = chunk.indexOf(10, start);
        const end = newline === -1 ? chunk.length : newline;
        const partial = chunk.subarray(start, end);
        length += partial.length;
        if (length > (peer ? MAX_BYTES : HANDSHAKE_BYTES)) return disconnect();
        fragments.push(partial);
        if (newline === -1) break;
        try { receive(JSON.parse(Buffer.concat(fragments, length).toString('utf8'))); }
        catch { return disconnect(); }
        fragments = [];
        length = 0;
        start = newline + 1;
      }
    });
    if (!server) write({ type: 'hello', nonce: clientNonce });
  });
}

module.exports = { authenticateControllerSocket };
