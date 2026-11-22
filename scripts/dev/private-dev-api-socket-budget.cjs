'use strict';
const {execFileSync} = require('node:child_process');
const {PRIVATE_DEV_API_HEALTH_TIMEOUT_MS} = require('./private-dev-api-health.cjs');

// Agle also hosts the Staging Pipeline controller and Staging Computer Use. On
// 2026-11-19 the local Worker stranded loopback connections between workerd and
// Miniflare until macOS's shared ephemeral port range was exhausted; every
// outbound connect on the Mac then failed with EADDRNOTAVAIL. The leak's trigger
// is not yet identified, so this bounds the damage: the Dev Worker tree may hold
// at most half of this machine's ephemeral ports, leaving the rest for everything
// else on the host.
// How many of the largest socket groups the restart log line names.
const REPORTED_SOCKET_GROUPS = 8;

function ephemeralPortCount() {
  const read = name => Number(execFileSync('sysctl', ['-n', name], {encoding: 'utf8', timeout: PRIVATE_DEV_API_HEALTH_TIMEOUT_MS}).trim());
  return read('net.inet.ip.portrange.last') - read('net.inet.ip.portrange.first') + 1;
}

function processTree(rootPid) {
  const tree = [rootPid];
  for (let index = 0; index < tree.length; index++) {
    let children = '';
    try {
      children = execFileSync('pgrep', ['-P', String(tree[index])], {encoding: 'utf8', timeout: PRIVATE_DEV_API_HEALTH_TIMEOUT_MS});
    } catch (error) {
      if (error.status !== 1) throw error; // pgrep exits 1 when there are no children.
    }
    for (const pid of children.split('\n').filter(Boolean).map(Number)) if (!tree.includes(pid)) tree.push(pid);
  }
  return tree;
}

/** Count TCP sockets held by the Worker process tree; summarize the largest groups. */
function inspectPrivateDevApiSockets(rootPid, limit = Math.floor(ephemeralPortCount() / 2)) {
  let output = '';
  try {
    output = execFileSync('lsof', ['-nP', '-a', '-p', processTree(rootPid).join(','), '-iTCP', '-F', 'cnT'],
      {encoding: 'utf8', timeout: PRIVATE_DEV_API_HEALTH_TIMEOUT_MS, maxBuffer: 64 << 20});
  } catch (error) {
    // lsof exits 1 when the tree holds no TCP sockets.
    if (error.status !== 1 || error.stdout === undefined) throw error;
    output = error.stdout;
  }
  let command = '?', name = null, count = 0;
  const groups = new Map();
  const flush = state => {
    if (name === null) return;
    count++;
    const [local, remote] = name.split('->');
    const key = `${command} ${remote ? 'to :' + remote.split(':').pop() : 'listen :' + local.split(':').pop()} ${state ?? '?'}`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
    name = null;
  };
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) { flush(); command = '?'; }
    else if (line.startsWith('c')) command = line.slice(1);
    else if (line.startsWith('f')) flush();
    else if (line.startsWith('n')) name = line.slice(1);
    else if (line.startsWith('TST=')) flush(line.slice(4));
  }
  flush();
  const top = [...groups].sort((a, b) => b[1] - a[1]).slice(0, REPORTED_SOCKET_GROUPS).map(([key, n]) => `${n} ${key}`);
  return {count, limit, exceeded: count > limit, top};
}

module.exports = {inspectPrivateDevApiSockets, processTree};
