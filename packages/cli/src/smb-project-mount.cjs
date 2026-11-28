'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const EJECT_TIMEOUT_MS = 15_000;

async function mountProject(args, port, share, user, secretFile) {
  // Use a fresh, private directory so mounting cannot hide a replica or build outputs.
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-smb-'));
  let ssh, mount, mounted = false;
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
    if (!ready) throw Error('The private SMB forward could not start');
    const target = '//' + encodeURIComponent(user) + '@127.0.0.1:' + port + '/' + encodeURIComponent(share);
    if (secretFile) {
      const password = await fs.readFile(secretFile, 'utf8');
      if (!/^[a-f0-9]{64}$/.test(password)) throw Error('Invalid private project credential');
      await fs.unlink(secretFile);
      mount = spawn('/usr/bin/expect', ['-f', path.join(__dirname, 'smb-project-login.exp'), target, directory],
        { stdio: ['pipe', 'inherit', 'inherit'] });
      mount.stdin.on('error', () => {});
      mount.stdin.end(password + '\n');
    } else {
      mount = spawn('/sbin/mount_smbfs', ['-s', '-o', 'sessionencrypt,soft,nosuid,nodev', target, directory],
        { stdio: 'inherit' });
    }
    const mountDone = once(mount, 'close');
    const result = await Promise.race([mountDone, closed.then(() => { mount?.kill(); return mountDone; })]);
    mount = undefined;
    if (result[0] !== 0) throw Error('macOS could not mount the encrypted SMB share');
    mounted = true;
    const volume = (await fs.stat(directory)).dev;
    if (process.send) process.send({ directory });
    else process.stdout.write(directory + '\n');
    // Finder eject or a lost enrolled connection ends this mount session.
    while (ssh.exitCode === null && !ssh.signalCode && (await fs.stat(directory)).dev === volume) {
      await delay(2000);
    }
  } finally {
    let canRemoveDirectory = !mounted;
    try {
      if (mounted && (await fs.stat(directory)).dev !== (await fs.stat(path.dirname(directory))).dev) {
        const eject = spawn('/sbin/umount', [directory], {
          stdio: 'inherit', signal: AbortSignal.timeout(EJECT_TIMEOUT_MS),
        });
        try {
          if ((await once(eject, 'close'))[0] !== 0) throw Error('macOS could not eject ' + directory);
        } finally {
          // After abort, a stalled system eject must not retain the Dev mount worker.
          eject.unref();
        }
      }
      canRemoveDirectory = true;
    } finally {
      stop();
      for (const signal of signals) process.removeListener(signal, stop);
      if (canRemoveDirectory) {
        await fs.rmdir(directory).catch(error => { if (!['EBUSY','ENOTEMPTY','ENOENT'].includes(error.code)) throw error; });
      }
    }
  }
  return { closed: true, exit_code: 0 };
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
module.exports = { mountProject, availablePort };
