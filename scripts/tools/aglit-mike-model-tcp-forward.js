#!/usr/bin/env node

const net = require('node:net');

const listenHost = process.env.AGLIT_MIKE_FORWARD_HOST || '192.168.64.1';
const listenPort = Number(process.env.AGLIT_MIKE_FORWARD_PORT || 49282);
const targetHost = process.env.AGLIT_MIKE_FORWARD_TARGET || 'mike.tailnet.ts.net';
const targetPort = Number(process.env.AGLIT_MIKE_FORWARD_TARGET_PORT || 443);

const server = net.createServer(client => {
  client.setNoDelay(true);
  client.setKeepAlive(true, 15_000);
  const upstream = net.createConnection({ host: targetHost, port: targetPort });
  upstream.setNoDelay(true);
  upstream.setKeepAlive(true, 15_000);

  const close = error => {
    if (error) process.stderr.write(`${new Date().toISOString()} ${error.message}\n`);
    client.destroy();
    upstream.destroy();
  };
  client.on('error', close);
  upstream.on('error', close);
  client.on('close', () => upstream.destroy());
  upstream.on('close', () => client.destroy());
  client.pipe(upstream).pipe(client);
});

server.listen(listenPort, listenHost, () => {
  process.stdout.write(`tcp://${listenHost}:${listenPort} -> ${targetHost}:${targetPort}\n`);
});
