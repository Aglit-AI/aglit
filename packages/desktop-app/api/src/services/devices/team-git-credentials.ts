import { execFile, spawn, type ExecFileOptions } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import type { FileStorageManager } from '../core/file-storage-manager';
import type { ToolExecutionContext } from '../tool/tool-provider-types';
import { readTeamDeviceCredential, shareFileCredential } from './team-device-credentials';

const run = promisify(execFile);
export const gitCredentialService = 'git-ssh:github.com';
const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";

// Git starts SSH children. Closing only Git on timeout can leave those children
// alive with an already-loaded key. Own the process group and close it before
// removing the temporary identity. Windows needs a native job-object boundary.
async function runGit(args: string[], options: ExecFileOptions): Promise<{ stdout: string; stderr: string }> {
  if (process.platform === 'win32') throw Error('Shared Git SSH execution currently requires macOS or Linux');
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd: options.cwd, env: options.env, detached: true,
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '', stderr = '', bytes = 0, failed = false;
    const closeGroup = () => {
      if (child.pid) {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* Already closed. */ }
      }
    };
    const cancel = () => { failed = true; closeGroup(); };
    const timer = setTimeout(cancel, options.timeout ?? 60000);
    options.signal?.addEventListener('abort', cancel, { once: true });
    if (options.signal?.aborted) cancel();
    const collect = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > (options.maxBuffer ?? 65536)) return cancel();
      if (stream === 'stdout') stdout += chunk.toString('utf8'); else stderr += chunk.toString('utf8');
    };
    child.stdout.on('data', chunk => collect('stdout', chunk));
    child.stderr.on('data', chunk => collect('stderr', chunk));
    child.on('error', () => { failed = true; });
    child.on('close', code => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', cancel);
      closeGroup();
      if (failed || code !== 0) reject(Error('Git process failed or was cancelled'));
      else resolve({ stdout, stderr });
    });
  });
}

export function githubRepository(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]{0,99}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(value) ||
      value.endsWith('.git') || value.includes('..')) throw Error('Use an exact GitHub owner/repository name, without a URL or .git suffix');
  return value.toLowerCase();
}

function readPrivateKey(filename: unknown): string {
  if (typeof filename !== 'string' || !path.isAbsolute(filename)) throw Error('An absolute private SSH key file is required');
  let fd: number | undefined;
  try {
    const stat = fs.lstatSync(filename);
    const parent = fs.lstatSync(path.dirname(filename));
    if (fs.realpathSync(filename) !== filename || stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 ||
        stat.size > 8192 || !parent.isDirectory() || parent.isSymbolicLink() ||
        (process.platform !== 'win32' && (stat.uid !== process.getuid?.() || parent.uid !== process.getuid?.() ||
          (stat.mode & 0o077) !== 0 || (parent.mode & 0o077) !== 0))) throw Error();
    fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const opened = fs.fstatSync(fd);
    if (opened.ino !== stat.ino || opened.dev !== stat.dev || opened.size > 8192) throw Error();
    const key = fs.readFileSync(fd, 'utf8');
    if (Buffer.byteLength(key) > 8192 || !/^-----BEGIN (OPENSSH|RSA|EC|PRIVATE) (?:PRIVATE )?KEY-----/.test(key)) throw Error();
    return key;
  } catch { throw Error('Private SSH key unavailable; check the original file ownership, permissions and format'); }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}

async function withKey<T>(key: string, use: (filename: string) => Promise<T>): Promise<T> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-git-'));
  const filename = path.join(directory, 'identity');
  try {
    fs.chmodSync(directory, 0o700);
    fs.writeFileSync(filename, key, { mode: 0o600, flag: 'wx' });
    return await use(filename);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** Import an existing key; no key material is accepted in tool arguments or returned. */
export async function shareGitKey(storage: FileStorageManager, context: ToolExecutionContext,
  repository: string, keyFile: unknown) {
  const key = readPrivateKey(keyFile);
  let fingerprint: string;
  try {
    const publicKey = await withKey(key, async filename => {
      const { stdout } = await run('ssh-keygen', ['-y', '-P', '', '-f', filename],
        { timeout: 5000, maxBuffer: 16384, signal: context.abortSignal });
      return stdout.trim();
    });
    const bytes = Buffer.from(publicKey.split(' ')[1], 'base64');
    fingerprint = 'SHA256:' + createHash('sha256').update(bytes).digest('base64').replace(/=+$/, '');
  } catch { throw Error('SSH key must be a valid unencrypted key; encrypted keys require an SSH-agent integration'); }
  context.abortSignal?.throwIfAborted();
  const result = await shareFileCredential(storage, context, gitCredentialService, repository, key);
  return { ...result, repository, fingerprint };
}

/** Keep key use inside one approved operation; subsequent operations re-read the team grant. */
export async function useGitKey(storage: FileStorageManager, context: ToolExecutionContext,
  repository: string, operation: unknown, repositoryPath: unknown, branch: unknown) {
  if (operation !== 'ls_remote' && operation !== 'push') throw Error('Choose ls_remote or push');
  if (operation === 'push' && (typeof repositoryPath !== 'string' || !path.isAbsolute(repositoryPath) ||
      typeof branch !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(branch)))
    throw Error('Push requires an absolute repository_path and an exact branch');
  if (operation === 'ls_remote' && (repositoryPath !== undefined || branch !== undefined))
    throw Error('ls_remote does not accept repository_path or branch');
  // No inherited Git configuration, alternate SSH command or agent can redirect key use.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GIT_|SSH_)/i.test(name)));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull,
    GIT_TERMINAL_PROMPT: '0', GIT_SSH_VARIANT: 'ssh' });
  if (operation === 'push') {
    try { await runGit(['check-ref-format', 'refs/heads/' + branch], { env, timeout: 5000, signal: context.abortSignal }); }
    catch { throw Error('Invalid destination branch'); }
  }
  const credential = await readTeamDeviceCredential(storage, context, gitCredentialService, repository);
  if (!credential) throw Error('No SSH key shared for this repository in the current team; share_git_key on its original source first');
  context.abortSignal?.throwIfAborted();
  return withKey(credential.password, async filename => {
    env.GIT_SSH_COMMAND = 'ssh -F ' + quote(os.devNull) + ' -i ' + quote(filename) +
      ' -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -o StrictHostKeyChecking=yes' +
      ' -o ForwardAgent=no -o ClearAllForwardings=yes -o ControlMaster=no -o ControlPath=none';
    const remote = 'git@github.com:' + repository + '.git';
    // Use a clean temporary Git directory so repository-local URL rewrites, hooks and
    // credentials cannot redirect the explicit host. Push exports only the requested HEAD.
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-git-operation-'));
    try {
      if (operation === 'push') {
        await runGit(['init', '--bare', directory], { env, timeout: 5000, signal: context.abortSignal });
        const source = fs.realpathSync(repositoryPath as string);
        await runGit(['-C', directory, '-c', 'core.hooksPath=' + os.devNull, 'fetch', '--no-tags', '--', source, 'HEAD'],
          { env, timeout: 30000, maxBuffer: 65536, signal: context.abortSignal });
      }
      const args = operation === 'ls_remote' ? ['-c', 'core.hooksPath=' + os.devNull, 'ls-remote', '--', remote] :
        ['-C', directory, '-c', 'core.hooksPath=' + os.devNull, 'push', '--porcelain', '--', remote, 'FETCH_HEAD:refs/heads/' + branch];
      try {
        const { stdout, stderr } = await runGit(args,
          { cwd: directory, env, timeout: 60000, maxBuffer: 65536, signal: context.abortSignal });
        return { repository, git_operation: operation, exit_code: 0, output: (stdout + stderr).slice(0, 65536) };
      } catch {
        context.abortSignal?.throwIfAborted();
        // Never return execFile errors: they include environment/command and captured data.
        throw Error('Git SSH operation failed. Check the GitHub key repository grant, existing github.com host trust and branch protections. No force push was attempted.');
      }
    } finally { fs.rmSync(directory, { recursive: true, force: true }); }
  });
}
