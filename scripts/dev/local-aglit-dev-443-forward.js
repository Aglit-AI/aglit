#!/usr/bin/env node
'use strict';

/**
 * Privileged TCP forwarder so local browsers can use https://app.aglit.dev
 * without a port. Listens on 127.0.0.1:443 and ::1:443, then forwards to
 * the unprivileged HTTPS subdomain proxy on 127.0.0.1:8788.
 */

const net = require('net');

const LISTEN_PORT = Number.parseInt(process.env.AGLIT_LOCAL_HTTPS_LISTEN_PORT || '443', 10);
const UPSTREAM_HOST = process.env.AGLIT_LOCAL_HTTPS_UPSTREAM_HOST || '127.0.0.1';
const UPSTREAM_PORT = Number.parseInt(process.env.AGLIT_LOCAL_SUBDOMAIN_PROXY_PORT || '8788', 10);
const LISTEN_HOSTS = ['127.0.0.1', '::1'];

function forward(client) {
  const upstream = net.connect(UPSTREAM_PORT, UPSTREAM_HOST);
  const fail = () => {
    client.destroy();
    upstream.destroy();
  };
  client.on('error', fail);
  upstream.on('error', fail);
  client.pipe(upstream);
  upstream.pipe(client);
}

function listen(host) {
  const server = net.createServer(forward);
  server.on('error', error => {
    console.error(`[aglit-dev-443] ${host}:${LISTEN_PORT} ${error.message}`);
    process.exit(1);
  });
  server.listen(LISTEN_PORT, host, () => {
    console.log(
      `[aglit-dev-443] ${host}:${LISTEN_PORT} -> ${UPSTREAM_HOST}:${UPSTREAM_PORT}`
    );
  });
}

for (const host of LISTEN_HOSTS) {
  listen(host);
}
