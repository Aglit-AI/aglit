import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export type CustomerCodexCommand = { command: string; args: readonly string[] };

function assertChatGPTCredential(credential: Buffer): void {
  const parsed = JSON.parse(credential.toString('utf8'));
  if (parsed.auth_mode !== 'chatgpt' || !parsed.tokens ||
      typeof parsed.tokens.access_token !== 'string' || !parsed.tokens.access_token ||
      typeof parsed.tokens.refresh_token !== 'string' || !parsed.tokens.refresh_token ||
      typeof parsed.tokens.id_token !== 'string' || !parsed.tokens.id_token || parsed.OPENAI_API_KEY)
    throw new Error('Provider login unavailable');
}

/** Only called after native user consent. Fixed path; no renderer paths or keychain enumeration. */
export async function importExistingCustomerCodex(options: {
  home: string; assertOwner: () => Promise<unknown>; signal: AbortSignal;
}): Promise<Buffer> {
  let credential: Buffer | undefined;
  let handle: number | undefined;
  try {
    await options.assertOwner();
    if (process.platform !== 'darwin' || options.signal.aborted || !path.isAbsolute(options.home))
      throw new Error('Provider login unavailable');
    const home = fs.realpathSync(options.home);
    const directory = path.join(home, '.codex');
    const directoryStat = fs.lstatSync(directory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() ||
        directoryStat.uid !== process.getuid?.() || (directoryStat.mode & 0o022) !== 0 ||
        fs.realpathSync(directory) !== directory)
      throw new Error('Provider login unavailable');
    handle = fs.openSync(path.join(directory, 'auth.json'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(handle);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.nlink !== 1 ||
        (stat.mode & 0o077) !== 0 || stat.size < 1 || stat.size > 1024 * 1024)
      throw new Error('Provider login unavailable');
    credential = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < credential.length) {
      const count = fs.readSync(handle, credential, offset, credential.length - offset, offset);
      if (!count) throw new Error('Provider login unavailable');
      offset += count;
    }
    const after = fs.fstatSync(handle);
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs ||
        fs.realpathSync(directory) !== directory)
      throw new Error('Provider login unavailable');
    assertChatGPTCredential(credential);
    await options.assertOwner();
    if (options.signal.aborted) throw new Error('Provider login cancelled');
    return credential;
  } catch {
    credential?.fill(0);
    throw new Error('Existing Codex login unavailable; use a new sign-in');
  } finally { if (handle !== undefined) fs.closeSync(handle); }
}

/** Trusted native driver only. No CLI output, credential paths or tokens cross IPC. */
export async function loginCustomerCodex(options: {
  root: string;
  command: CustomerCodexCommand;
  assertOwner: () => Promise<unknown>;
  signal: AbortSignal;
}): Promise<Buffer> {
  await options.assertOwner();
  if (options.signal.aborted || !path.isAbsolute(options.command.command))
    throw new Error('Provider login unavailable');
  const directory = fs.mkdtempSync(path.join(options.root, 'codex-login-'));
  fs.chmodSync(directory, 0o700);
  const home = path.join(directory, 'home');
  const codex = path.join(home, '.codex');
  fs.mkdirSync(codex, { recursive: true, mode: 0o700 });
  const cancellation = new AbortController();
  const abort = () => cancellation.abort();
  options.signal.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, 4 * 60 * 1000);
  let checking = false;
  const ownerTimer = setInterval(() => {
    if (checking) return;
    checking = true;
    void options.assertOwner().catch(abort).finally(() => { checking = false; });
  }, 1000);
  // A closed environment cannot inherit an existing employee's provider credentials,
  // proxy token, config, shell initialization or NODE_OPTIONS.
  const env: NodeJS.ProcessEnv = {
    HOME: home, CODEX_HOME: codex, XDG_CONFIG_HOME: path.join(home, '.config'),
    TMPDIR: directory, PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    LANG: 'en_US.UTF-8', ELECTRON_RUN_AS_NODE: '1',
  };
  const run = (args: string[]) => new Promise<void>((resolve, reject) => {
    if (cancellation.signal.aborted) return reject(new Error('Provider login cancelled'));
    const child = spawn(options.command.command, [...options.command.args, ...args], {
      cwd: home, env, stdio: 'ignore', shell: false, signal: cancellation.signal,
    });
    let kill: ReturnType<typeof setTimeout> | undefined;
    const stop = () => { kill = setTimeout(() => child.kill('SIGKILL'), 2000); };
    cancellation.signal.addEventListener('abort', stop, { once: true });
    let failed = false;
    child.on('error', () => { failed = true; });
    // Wait for close, including cancellation, before removing login state.
    child.once('close', code => {
      cancellation.signal.removeEventListener('abort', stop);
      if (kill) clearTimeout(kill);
      if (failed || code !== 0 || cancellation.signal.aborted)
        reject(new Error('Provider login unavailable or cancelled'));
      else resolve();
    });
  });
  try {
    await run(['login']);
    await run(['login', 'status']);
    await options.assertOwner();
    if (cancellation.signal.aborted) throw new Error('Provider login cancelled');
    const handle = fs.openSync(path.join(codex, 'auth.json'), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let credential: Buffer | undefined;
    try {
      const stat = fs.fstatSync(handle);
      if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.size < 1 || stat.size > 1024 * 1024)
        throw new Error('Provider login unavailable');
      credential = fs.readFileSync(handle);
      assertChatGPTCredential(credential);
      return credential;
    } catch {
      credential?.fill(0);
      throw new Error('Provider login unavailable');
    } finally { fs.closeSync(handle); }
  } finally {
    clearTimeout(timeout);
    clearInterval(ownerTimer);
    options.signal.removeEventListener('abort', abort);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
