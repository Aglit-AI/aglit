'use strict';
const {execFileSync} = require('node:child_process');

// Agle also hosts the Staging Pipeline controller and Staging Computer Use. On
// 2026-11-19 the local Worker stranded ~16k loopback connections between workerd
// and Miniflare's loopback server within an hour, exhausting macOS's shared
// ephemeral port range (49152-65535). Every outbound connect on the Mac then
// failed with EADDRNOTAVAIL: Pipeline steps, device SSH and Staging chats.
// A healthy Dev Worker tree holds well under 200 TCP sockets.
const PRIVATE_DEV_API_SOCKET_LIMIT = 4000;

function processTree(rootPid) {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid='], {encoding: 'utf8', timeout: 20_000})
    .trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
  const tree = new Set([rootPid]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, ppid] of rows) if (tree.has(ppid) && !tree.has(pid)) { tree.add(pid); grew = true; }
  }
  return [...tree];
}

/** Count TCP sockets held by the Worker process tree; summarize the largest groups. */
function inspectPrivateDevApiSockets(rootPid, limit = PRIVATE_DEV_API_SOCKET_LIMIT) {
  let output = '';
  try {
    output = execFileSync('lsof', ['-nP', '-a', '-p', processTree(rootPid).join(','), '-iTCP', '-F', 'cnT'],
      {encoding: 'utf8', timeout: 20_000, maxBuffer: 64 << 20});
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
  const top = [...groups].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([key, n]) => `${n} ${key}`);
  return {count, limit, exceeded: count > limit, top};
}

module.exports = {inspectPrivateDevApiSockets, PRIVATE_DEV_API_SOCKET_LIMIT};
