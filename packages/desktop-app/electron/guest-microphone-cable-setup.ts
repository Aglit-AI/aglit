import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import {
  blackHoleGuestInstallCommand,
  type GuestBlackHoleReceipt,
} from '../../host-setup-shared/src/contracts/guest-blackhole-installer.cjs';

/** Desktop owns this prerequisite for existing guests as well as fresh setup.
 * Never runs on the physical Host, changes audio defaults, or restarts a guest.
 */
export async function setupGuestMicrophoneCable(deps: {
  profile: string;
  signal: AbortSignal;
  assertCurrent(): void;
}): Promise<GuestBlackHoleReceipt | null> {
  if (process.platform !== 'darwin') return null;
  const { stdout } = await promisify(execFile)('/usr/sbin/sysctl', ['-n', 'hw.model'], {
    encoding: 'utf8', timeout: 5000, maxBuffer: 256,
  });
  if (!/^VirtualMac[0-9,]+$/.test(stdout.trim())) return null;
  const uid = process.getuid?.();
  if (!uid) throw Error('Guest audio setup requires the desktop user');
  const assertCurrent = () => {
    if (deps.signal.aborted) throw Error('Guest audio setup cancelled');
    deps.assertCurrent();
    const st = fs.lstatSync(deps.profile);
    if (!st.isDirectory() || st.isSymbolicLink() || st.uid !== uid ||
        (st.mode & 0o022) || fs.realpathSync(deps.profile) !== deps.profile)
      throw Error('Original desktop profile required for guest audio setup');
  };
  assertCurrent();
  const command = blackHoleGuestInstallCommand('interactive');
  const sourceSha256 = createHash('sha256').update(command).digest('hex');
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', command], {
      env: { HOME: os.homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
      stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    });
    let output = '', failed = false, closed = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      failed = true;
      if (!closed && child.pid) try { process.kill(-child.pid, 'SIGTERM'); } catch {}
      killTimer ??= setTimeout(() => {
        if (!closed && child.pid) try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      }, 2000);
    };
    const timer = setTimeout(stop, 180_000);
    deps.signal.addEventListener('abort', stop, { once: true });
    child.stdout.on('data', bytes => { output += bytes; if (output.length > 4096) stop(); });
    child.stderr.on('data', () => {});
    child.once('error', () => { failed = true; });
    child.once('close', code => {
      closed = true;
      clearTimeout(timer); clearTimeout(killTimer);
      deps.signal.removeEventListener('abort', stop);
      if (failed || code !== 0) reject(Error('Guest microphone cable setup did not complete'));
      else resolve(output);
    });
    if (deps.signal.aborted) stop();
  });
  assertCurrent();
  const result = JSON.parse(output) as GuestBlackHoleReceipt;
  if (!result || Object.keys(result).sort().join(',') !== 'installedByBootstrap,restartRequired,state,version' ||
      !['installed', 'awaiting-administrator'].includes(result.state) ||
      typeof result.version !== 'string' || !/^[0-9.]{1,128}$/.test(result.version) ||
      typeof result.installedByBootstrap !== 'boolean' || typeof result.restartRequired !== 'boolean')
    throw Error('Invalid guest microphone cable receipt');
  // A versioned, source-bound installation receipt is evidence only. Always
  // recheck CoreAudio on the next launch, including after a requested restart.
  const receipt = path.join(deps.profile, `guest-microphone-cable-v1-${sourceSha256}.json`);
  try {
    fs.writeFileSync(receipt, JSON.stringify({ kind: 'guest-microphone-cable-v1', uid, sourceSha256, result }),
      { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const fd = fs.openSync(receipt, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.uid !== uid || st.nlink !== 1 ||
          (st.mode & 0o777) !== 0o600 || st.size < 1 || st.size > 4096)
        throw Error('Private guest audio installation receipt required');
      const previous = JSON.parse(fs.readFileSync(fd, 'utf8'));
      if (!previous || Object.keys(previous).sort().join(',') !== 'kind,result,sourceSha256,uid' ||
          previous.kind !== 'guest-microphone-cable-v1' || previous.uid !== uid ||
          previous.sourceSha256 !== sourceSha256)
        throw Error('Original guest audio installation receipt required');
    } finally { fs.closeSync(fd); }
  }
  return result;
}
