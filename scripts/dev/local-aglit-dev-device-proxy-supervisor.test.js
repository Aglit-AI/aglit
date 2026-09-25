'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { readDeviceProxyConfig } = require('./local-aglit-dev-device-proxy-config');

test('device ingress config is opt-in, explicit IPv4 and unprivileged', () => {
  assert.equal(readDeviceProxyConfig({}), null);
  const base = {
    AGLIT_DEV_DEVICE_PROXY_LISTEN: '192.0.2.10',
    AGLIT_DEV_DEVICE_PROXY_PEER: '192.0.2.11',
  };
  assert.deepEqual(readDeviceProxyConfig(base), {
    host: '192.0.2.10',
    peer: '192.0.2.11',
    port: 64443,
    upstream: 8788,
  });
  for (const updates of [
    { AGLIT_DEV_DEVICE_PROXY_LISTEN: '0.0.0.0' },
    { AGLIT_DEV_DEVICE_PROXY_PEER: '::1' },
    { AGLIT_DEV_DEVICE_PROXY_PEER: '' },
    { AGLIT_DEV_DEVICE_PROXY_PORT: '443' },
    { AGLIT_DEV_DEVICE_PROXY_PORT: '1234;bad' },
    { AGLIT_DEV_DEVICE_PROXY_PORT: '8788' },
  ]) {
    assert.throws(() => readDeviceProxyConfig({ ...base, ...updates }));
  }
});

for (const mode of ['', '--device-proxy-only'])
  test(
    `normal stack ${mode} owns, recovers and stops only its optional device ingress`,
    { timeout: 18000 },
    async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-proxy-supervisor-'));
      const bin = path.join(tmp, 'bin');
      fs.mkdirSync(bin);
      fs.writeFileSync(
        path.join(bin, 'lsof'),
        '#!/bin/sh\ncase "$*" in *TCP:8787*|*TCP:8788*|*TCP:8789*) exit 0;; *) exit 1;; esac\n',
        { mode: 0o755 }
      );
      fs.writeFileSync(
        path.join(bin, 'pnpm'),
        '#!/bin/sh\necho unexpected-service-launch >> "$TMPDIR/unexpected"\nexit 1\n',
        { mode: 0o755 }
      );
      const allocation = net.createServer();
      await new Promise(r => allocation.listen(0, '127.0.0.1', r));
      const port = allocation.address().port;
      await new Promise(r => allocation.close(r));
      let output = '';
      const launched = [];
      const child = spawn(
        '/bin/bash',
        [path.join(__dirname, 'run-public-api-stack.sh'), ...(mode ? [mode] : [])],
        {
          env: {
            ...process.env,
            TMPDIR: tmp,
            PATH: bin + path.delimiter + process.env.PATH,
            AGLIT_PUBLIC_API_DEV_WITH_MODEL_PROXY: '0',
            AGLIT_DEV_DEVICE_PROXY_LISTEN: '127.0.0.1',
            AGLIT_DEV_DEVICE_PROXY_PEER: '192.0.2.11',
            AGLIT_DEV_DEVICE_PROXY_PORT: String(port),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        }
      );
      const capture = d => {
        output += d;
        for (const m of output.matchAll(/Device ingress ready; PID (\d+)/g))
          if (!launched.includes(+m[1])) launched.push(+m[1]);
      };
      child.stdout.on('data', capture);
      child.stderr.on('data', capture);
      const until = async predicate => {
        const end = Date.now() + 10000;
        while (!predicate()) {
          if (Date.now() > end) throw new Error(output);
          await new Promise(r => setTimeout(r, 50));
        }
      };
      try {
        await until(() => launched.length === 1);
        const body = await new Promise((resolve, reject) =>
          http
            .get({ host: '127.0.0.1', port, path: '/aglit-local-dev.pac' }, r => {
              let b = '';
              r.on('data', d => (b += d));
              r.on('end', () => resolve(b));
            })
            .on('error', reject)
        );
        assert.match(body, /host === "console.aglit.app"/);
        process.kill(launched[0], 'SIGTERM');
        await until(() => launched.length === 2);
        assert.equal(
          fs.existsSync(path.join(tmp, 'unexpected')),
          false,
          'Healthy public workers must be reused'
        );
      } finally {
        child.kill('SIGTERM');
        await until(() => child.exitCode !== null || child.signalCode !== null);
        for (const pid of launched)
          assert.throws(() => process.kill(pid, 0), 'Owned ingress survived normal cleanup');
        assert.equal(
          fs.existsSync(
            path.join(
              tmp,
              mode ? `aglit-ai-device-proxy-${port}.lock` : 'aglit-ai-public-api-dev.lock'
            )
          ),
          false
        );
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  );
