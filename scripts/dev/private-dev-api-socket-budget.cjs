'use strict';
const {execFile} = require('node:child_process');
const run = require('node:util').promisify(execFile);
const {PRIVATE_DEV_API_HEALTH_TIMEOUT_MS} = require('./private-dev-api-health.cjs');
const options = {encoding: 'utf8', timeout: PRIVATE_DEV_API_HEALTH_TIMEOUT_MS};

// Agle also hosts the Staging Pipeline controller and Staging Computer Use. On
// 2026-11-19 the local Worker stranded loopback connections between workerd and
// Miniflare until macOS's shared ephemeral port range was exhausted; every
// outbound connect on the Mac then failed with EADDRNOTAVAIL. The leak's trigger
// is not yet identified, so this bounds the damage: the Dev Worker tree may hold
// at most half of this machine's ephemeral ports, leaving the rest for everything
// else on the host.
// How many of the largest socket groups the restart log line names.
const REPORTED_SOCKET_GROUPS = 8;

async function ephemeralPortCount() {
  const {stdout} = await run('sysctl', ['-n', 'net.inet.ip.portrange.first', 'net.inet.ip.portrange.last'], options);
  const [first, last] = stdout.trim().split(/\s+/).map(Number);
  if (!(first > 0 && first <= last && last <= 65535)) throw Error('Invalid ephemeral port range');
  return last - first + 1;
}

// The supervisor also accepts API connections. Never block its event loop
// on diagnostics, especially when macOS is paging under memory pressure.
async function processTree(rootPid) {
  const {stdout} = await run('ps', ['-axo', 'pid=,ppid='], options);
  const children = new Map();
  for (const line of stdout.trim().split('\n')) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number);
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(pid);
  }
  const tree = [rootPid];
  for (let index = 0; index < tree.length; index++) {
    for (const pid of children.get(tree[index]) ?? []) if (!tree.includes(pid)) tree.push(pid);
  }
  return tree;
}

/** Count TCP sockets held by the Worker process tree; summarize the largest groups. */
async function inspectPrivateDevApiSockets(rootPid, limit) {
  limit ??= Math.floor(await ephemeralPortCount() / 2);
  const pids = await processTree(rootPid);
  let output = '';
  try {
    output = (await run('lsof', ['-nP', '-a', '-p', pids.join(','), '-iTCP', '-F', 'cnT'],
      {...options, maxBuffer: 64 << 20})).stdout;
  } catch (error) {
    // lsof exits 1 when the tree holds no TCP sockets.
    if (error.code !== 1 || error.stdout === undefined) throw error;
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
