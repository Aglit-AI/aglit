'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const EJECT_TIMEOUT_MS = 15_000;
// The managed login has two 30 s Expect prompts. Its final wait can still
// hang after either timeout or a dropped tunnel (Milly, December 8-14).
const MANAGED_LOGIN_TIMEOUT_MS = 75_000;
const LOGIN_STOP_GRACE_MS = 3_000;
// SMB logins tried over one live SSH forward before the worker opens a new tunnel,
// and how long a mount must hold before its drop counts as a fresh failure.
const SAME_TUNNEL_MOUNTS = 3;
const HELD_MOUNT_MS = 60_000;
const PROBE_TIMEOUT_MS = 2_000;
// A wedged smbfs session can block stat/readdir indefinitely instead of failing with
// ENOTCONN, so every health check on the mount must be time-bounded.
const HEALTH_TIMEOUT_MS = Number(process.env.AGLIT_SMB_HEALTH_TIMEOUT_MS) || 10_000;
// Checks in a row that must go unanswered before the session counts as dead. Over a
// relayed tailnet one listing can stall past HEALTH_TIMEOUT_MS while the session is fine;
// remounting on a single miss blanked every project folder for a minute at a time.
const HEALTH_MISSES = 3;

// Returns the volume's device number, or undefined when the volume errors or does not
// answer within HEALTH_TIMEOUT_MS. Listing the root forces a server round trip; a bare
// stat of the mount root can be answered from cache while every other path is dead.
async function respondingDevice(directory, { list = false, session } = {}) {
  let timer;
  const timeout = new Promise(resolve => { timer = setTimeout(resolve, HEALTH_TIMEOUT_MS, undefined); timer.unref?.(); });
  // A timed-out native read still occupies a thread. Share it across misses
  // of this login only, never with a replacement volume or a cleanup stat.
  const check = session?.pending ?? (async () => {
    if (list) {
      const handle = await fs.opendir(directory, { bufferSize: 1 });
      try { await handle.read(); } finally { await handle.close(); }
    }
    return (await fs.stat(directory)).dev;
  })().catch(() => undefined);
  if (session && !session.pending) {
    session.pending = check;
    void check.then(() => { delete session.pending; });
  }
  try { return await Promise.race([check, timeout]); } finally { clearTimeout(timer); }
}

// `//user@HOST:PORT/share on /private/var/.../aglit-smb-XXXX (smbfs, ...)`, where HOST is
// 127.0.0.1 (older mounts) or a per-session aglit-project-<hex>.localhost alias.
function parseProjectMounts(mountOutput) {
  const mounts = [];
  for (const line of String(mountOutput).split('\n')) {
    const match = line.match(/^\/\/[^@\s]+@(?:127\.0\.0\.1|aglit-project-[0-9a-f]{16}\.localhost):(\d+)\/\S* on (\/.*\/aglit-smb-[^/\s]+) \(smbfs\b/);
    if (match) mounts.push({ port: Number(match[1]), directory: match[2], target: line.split(' on ')[0] });
  }
  return mounts;
}

function forwardIsAlive(port) {
  return new Promise(resolve => {
    const socket = require('node:net').connect({ host: '127.0.0.1', port });
    const finish = alive => { socket.destroy(); resolve(alive); };
    socket.setTimeout(PROBE_TIMEOUT_MS, () => finish(true));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

// A mount worker that is killed (app restart, SIGKILL) never runs its eject, so its
// smbfs mount outlives the closed SSH forward. macOS then refuses every new mount of
// that share ("synced project unavailable"). Force-eject only mounts whose forward is
// gone; a live forward belongs to another running mount worker.
async function projectMountAt(directory) {
  const lister = spawn('/sbin/mount', [], { stdio: ['ignore', 'pipe', 'ignore'], signal: AbortSignal.timeout(EJECT_TIMEOUT_MS) });
  let output = '';
  lister.stdout.on('data', chunk => { output += chunk; });
  lister.on('error', () => {});
  if ((await once(lister, 'close'))[0] !== 0) throw Error('Could not inspect project mounts');
  return parseProjectMounts(output).find(entry => entry.directory === directory);
}
async function clearStaleProjectMounts(directory, share, user, log = message => process.stderr.write(message + '\n')) {
  if (process.platform !== 'darwin' || !directory) return [];
  const entry = await projectMountAt(directory);
  if (entry) {
    const { port, target } = entry;
    if (!target.startsWith('//' + encodeURIComponent(user) + '@') ||
        !target.endsWith('/' + encodeURIComponent(share))) throw Error('Unexpected project mount');
    if (await forwardIsAlive(port)) throw Error('Project mount is already in use');
    if (!(await forceEject(directory, target))) throw Error('Could not eject stale project mount');
    log('Ejected stale project mount ' + directory + ' (forward 127.0.0.1:' + port + ' closed)');
    return [directory];
  }
  return [];
}

async function forceEject(directory, target) {
  if (!target || (await projectMountAt(directory))?.target !== target) return false;
  const eject = spawn('/sbin/umount', ['-f', directory], { stdio: 'ignore', signal: AbortSignal.timeout(EJECT_TIMEOUT_MS) });
  eject.on('error', () => {});
  try { return (await once(eject, 'close'))[0] === 0; } finally { eject.unref(); }
}

// While no volume is mounted, the mount point is an ordinary local folder. Agents whose
// shell re-enters it during a reconnect gap wrote there and the remount hid their work
// (EFTO-503: Mike's docs/delegation-probes/mike-2026-12-01.md never reached the source).
// The user-immutable flag makes those writes fail with EPERM. It is set only while the
// share is unmounted between reconnects and cleared just before mount_smbfs runs.
async function sealMountPoint(directory, sealed) {
  const point = await fs.lstat(directory);
  if (!point.isDirectory() || point.uid !== process.getuid() ||
      point.dev !== (await fs.stat(path.dirname(directory))).dev)
    throw Error('Project mount point is occupied');
  const flags = spawn('/usr/bin/chflags', ['-h', sealed ? 'uchg' : 'nouchg', directory], { stdio: 'ignore', signal: AbortSignal.timeout(EJECT_TIMEOUT_MS) });
  flags.on('error', () => {});
  const [code] = await once(flags, 'close');
  if (code !== 0) throw Error('Could not ' + (sealed ? 'seal' : 'unseal') + ' project mount point ' + directory);
}

// Keep the covered local folder read-only even while SMB is mounted. Otherwise
// an eject exposes a writable directory before the worker can restore uchg.
// Pin the inode so a concurrent mount cannot redirect chmod to the share.
async function guardLocalDirectory(directory) {
  const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW } = fs.constants;
  const handle = await fs.open(directory, O_RDONLY | O_DIRECTORY | O_NOFOLLOW);
  try {
    const point = await handle.stat();
    if (point.uid !== process.getuid() || point.dev !== (await fs.stat(path.dirname(directory))).dev)
      throw Error('Project mount point is occupied');
    if ((point.mode & 0o777) !== 0o500) await handle.chmod(0o500);
    if ((await fs.readdir(directory)).length) throw Error('Local project files appeared before mount');
  } finally {
    await handle.close();
  }
}

// Never mount over local files: move anything written into an unmounted mount point
// aside, loudly, so it can be recovered instead of silently disappearing under the share.
async function setAsideStrandedWrites(directory, log = message => process.stderr.write(message + '\n')) {
  const entries = await fs.readdir(directory);
  if (!entries.length) return undefined;
  const aside = directory + '.stranded-' + new Date().toISOString().replace(/[:.]/g, '-');
  await sealMountPoint(directory, false);
  await fs.rename(directory, aside);
  await fs.mkdir(directory, { mode: 0o500 });
  log('Project files written while the share was disconnected were moved to ' + aside + ': ' + entries.join(', '));
  return aside;
}

async function releaseMountPoint(directory) {
  await sealMountPoint(directory, false).catch(() => {});
  await fs.rmdir(directory).catch(() => {});
}

// `reuseDirectory` keeps one mount point across reconnects, so a running agent's
// working directory survives a dropped tunnel (EFTO-503: Mike lost aglit-smb-x1RbS6
// mid-task with ENOTCONN and nothing remounted it). The result reports whether the
// person ejected the volume ('ejected') or the connection dropped ('disconnected').
async function mountProject(args, port, share, user, secretFile, reuseDirectory) {
  // Use a fresh, private directory so mounting cannot hide a replica or build outputs.
  let directory;
  if (reuseDirectory) {
    directory = reuseDirectory;
    const profile = process.env.AGLIT_PROJECT_MOUNT_PROFILE;
    if (!profile) throw Error('Project mount profile required');
    const profileKey = require('node:crypto').createHash('sha256').update(profile).digest('hex').slice(0, 12);
    const root = path.join(os.homedir(), '.aglit-ai', 'project-mounts', profileKey);
    if (directory !== path.join(root, 'aglit-smb-' + share) || !/^[a-zA-Z0-9._-]+$/.test(share) ||
        await fs.realpath(root) !== root) throw Error('Unexpected project directory');
    const worker = JSON.parse(await fs.readFile(directory + '.worker.json', 'utf8'));
    if (worker.pid !== process.pid || !worker.binding)
      throw Error('Project mount ownership changed');
    if (worker.groupId !== share) throw Error('Unexpected project share');
    await clearStaleProjectMounts(directory, share, user);
    await fs.mkdir(directory, { recursive: true, mode: 0o500 });
    // The SSH handshake can take minutes. Never expose a writable local
    // directory to project clients while waiting for the authenticated forward.
    await sealMountPoint(directory, true);
  } else {
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-smb-'));
  }
  let ssh, mount, mountedTarget, reason = 'disconnected';
  const stop = () => { mount?.kill('SIGTERM'); ssh?.kill('SIGTERM'); };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  for (const signal of signals) process.once(signal, stop);
  try {
    // OpenSSH runs LocalCommand only after authenticating the remote host and
    // successfully binding all required forwards (ExitOnForwardFailure=yes).
    ssh = spawn('/usr/bin/ssh', ['-o', 'PermitLocalCommand=yes', '-o', 'LocalCommand=/bin/echo ready', ...args],
      { stdio: ['ignore', 'pipe', 'inherit'] });
    const closed = once(ssh, 'close');
    const ready = await Promise.race([
      once(ssh.stdout, 'data').then(([chunk]) => chunk.toString().trim() === 'ready'),
      closed.then(() => false),
    ]);
    if (!ready) throw Object.assign(Error('The private SMB forward could not start'), { code: 'SMB_FORWARD_START_FAILED' });
    // The source starts this share once per tunnel. Keep its password for the life of the
    // forward, so a failed or dropped SMB login is retried over the same tunnel instead of
    // tearing it down and opening another (Miki, 2026-12-07: seven shares opened a new
    // tunnel, key and source session on every drop and leaked their tunnel folders).
    let password;
    if (secretFile) {
      password = await fs.readFile(secretFile, 'utf8');
      if (!/^[a-f0-9]{64}$/.test(password)) throw Error('Invalid private project credential');
      await fs.unlink(secretFile);
    }
    const forwardUp = () => ssh.exitCode === null && !ssh.signalCode;
    for (let failures = 0; ;) {
      // macOS reuses a live SMB session to the same user@host and ignores the port, so a second
      // mount of this share (Dev beside Staging, or a remount beside a dead session) would log in
      // to the old server with the new password: "Authentication error". A per-session loopback
      // name (*.localhost resolves to 127.0.0.1, as on Windows) keeps every mount's session its own.
      const host = 'aglit-project-' + require('node:crypto').randomBytes(8).toString('hex') + '.localhost';
      const target = '//' + encodeURIComponent(user) + '@' + host + ':' + port + '/' + encodeURIComponent(share);
      if (reuseDirectory) {
        // Keep the seal through the directory scan. Nonempty directories are
        // moved aside by setAsideStrandedWrites before a new one is created.
        if (!await setAsideStrandedWrites(directory)) await sealMountPoint(directory, false);
      }
      await guardLocalDirectory(directory);
      // Both login paths explicitly retain the old 0700 SMB defaults rather
      // than inheriting the read-only mode of the covered directory.
      if (password) {
        mount = spawn('/usr/bin/expect', ['-f', path.join(__dirname, 'smb-project-login.exp'), target, directory],
          { stdio: ['pipe', 'inherit', 'pipe'] });
        mount.stdin.on('error', () => {});
        mount.stdin.end(password + '\n');
      } else {
        mount = spawn('/sbin/mount_smbfs', ['-s', '-d', '0700', '-f', '0700', '-o', 'sessionencrypt,soft,nosuid,nodev', target, directory],
          { stdio: ['ignore', 'inherit', 'pipe'] });
      }
      // Keep mount_smbfs's last words: a bare exit status hides auth, protocol and encryption failures.
      let mountError = '';
      mount.stderr.on('data', chunk => { mountError = (mountError + chunk).slice(-400); process.stderr.write(chunk); });
      const login = mount;
      let forceStop;
      const stopLogin = () => {
        if (forceStop || login.exitCode !== null || login.signalCode !== null) return;
        login.kill('SIGTERM');
        // Expect can ignore SIGTERM while waiting for mount_smbfs. Target
        // only this attempt, never a later retry or the worker process group.
        forceStop = setTimeout(() => {
          if (login.exitCode === null && login.signalCode === null) login.kill('SIGKILL');
        }, LOGIN_STOP_GRACE_MS);
        forceStop.unref();
      };
      const mountDone = once(login, 'close');
      ssh.once('close', stopLogin);
      if (!forwardUp()) stopLogin();
      // Interactive mounts may wait for user input. Bound only unattended logins.
      const deadline = password ? setTimeout(stopLogin, MANAGED_LOGIN_TIMEOUT_MS) : undefined;
      let result;
      try {
        result = await mountDone;
      } finally {
        clearTimeout(deadline);
        clearTimeout(forceStop);
        ssh.removeListener('close', stopLogin);
        mount = undefined;
      }
      if (result[0] !== 0) {
        const detail = mountError.trim().split('\n').pop().replace(/\/\/\S*@\S*/g, '<share>').slice(0, 160);
        const error = Error('macOS could not mount the encrypted SMB share' + (detail ? ': ' + detail : ''));
        if (!forwardUp() || ++failures >= SAME_TUNNEL_MOUNTS) throw error;
        if (reuseDirectory) await sealMountPoint(directory, true);
        process.stderr.write(error.message + '; retrying over the same tunnel\n');
        await delay(2000 * 2 ** (failures - 1));
        if (!forwardUp()) throw error;
        continue;
      }
      mountedTarget = target;
      const mountedAt = Date.now();
      const volume = await respondingDevice(directory, { list: true });
      if (volume === undefined || volume === (await fs.stat(path.dirname(directory))).dev ||
          !forwardUp() || (reuseDirectory && (await projectMountAt(directory))?.target !== target))
        throw Error('Project share unavailable after login');
      process.emit('aglit-project-mounted', directory);
      // A mount worker keeps running after the app that started it exits; tell only a live parent.
      if (process.send) { if (process.connected) try { process.send({ directory }); } catch { /* parent exited */ } }
      else process.stdout.write(directory + '\n');
      // Finder eject or a lost enrolled connection ends this mount session.
      // An error or a hang (EFTO-503: Mike's aglit-smb-BN6Qap returned ENOTCONN on writes
      // while `ls` of the root blocked) means the SMB session died behind a live forward.
      const session = {};
      let dead = false, misses = 0;
      while (forwardUp()) {
        const current = await respondingDevice(directory, { list: true, session });
        if (current === undefined) {
          if (++misses >= HEALTH_MISSES) { dead = true; break; }
          await delay(2000);
          continue;
        }
        misses = 0;
        if (current !== volume) { reason = 'ejected'; break; }
        await delay(2000);
      }
      if (!dead || !forwardUp()) break;
      // The forward is still up: clear the dead session and log in again over this tunnel.
      // After repeated quick drops, return 'disconnected' so the worker opens a fresh tunnel.
      if (Date.now() - mountedAt >= HELD_MOUNT_MS) failures = 0;
      if (++failures >= SAME_TUNNEL_MOUNTS) break;
      process.stderr.write('Project share session at ' + directory + ' stopped responding; remounting over the same tunnel\n');
      if (!(await forceEject(directory, mountedTarget).catch(() => false))) break;
      await fs.mkdir(directory, { recursive: true, mode: 0o500 });
      await sealMountPoint(directory, true).catch(() => undefined);
      await delay(2000 * 2 ** (failures - 1));
      if (!forwardUp()) break;
      // The next login unseals the directory after checking for local files.
      if (!reuseDirectory) {
        await sealMountPoint(directory, false);
        await setAsideStrandedWrites(directory);
      }
    }
  } finally {
    try {
      if (mountedTarget && (await projectMountAt(directory))?.target === mountedTarget) {
        const [own, parent] = await Promise.all([respondingDevice(directory), respondingDevice(path.dirname(directory))]);
        // A dead session cannot be stat'ed; force-eject it so the folder can be reused.
        // A dropped forward cannot complete a polite eject; force it so reconnects are quick.
        if (own === undefined || (own !== parent && (ssh?.exitCode !== null || ssh?.signalCode))) {
          if (!(await forceEject(directory, mountedTarget).catch(() => false))) process.stderr.write('macOS could not eject ' + directory + '\n');
        } else if (own !== parent) {
          const eject = spawn('/sbin/umount', [directory], { stdio: 'ignore', signal: AbortSignal.timeout(EJECT_TIMEOUT_MS) });
          eject.on('error', () => {});
          let ok = false;
          // After abort, a stalled system eject must not retain the Dev mount worker.
          try { ok = (await once(eject, 'close'))[0] === 0; } finally { eject.unref(); }
          if (!ok && !(await forceEject(directory, mountedTarget).catch(() => false)))
            process.stderr.write('macOS could not eject ' + directory + '\n');
        }
      }
    } finally {
      stop();
      for (const signal of signals) process.removeListener(signal, stop);
      if (reuseDirectory || (mountedTarget && reason === 'disconnected')) {
        // A reconnect will remount here: keep the folder (an agent's `mkdir -p` would
        // recreate a removed one) and seal it until then. Never flag a live mount.
        const [own, parent] = await Promise.all([respondingDevice(directory), respondingDevice(path.dirname(directory))]);
        if (own !== undefined && own === parent)
          await sealMountPoint(directory, true).catch(error => process.stderr.write(error.message + '\n'));
      } else {
        await releaseMountPoint(directory);
      }
    }
  }
  return { closed: true, exit_code: 0, reason, directory };
}
// OpenSSH performs the final exclusive bind with ExitOnForwardFailure.
async function availablePort() {
  const listener = require('node:net').createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}
module.exports = {
  mountProject, availablePort, clearStaleProjectMounts, parseProjectMounts, respondingDevice,
  sealMountPoint, setAsideStrandedWrites, releaseMountPoint,
};
