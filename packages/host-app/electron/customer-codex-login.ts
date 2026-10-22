import { ensureCustomerWindowsPrivateDirectory, runCustomerWindowsVerification } from './customer-windows-guest-custody';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';

export type CustomerCodexCommand = { command: string; args: readonly string[] };

function assertChatGPTCredential(credential: Buffer): void {
  const parsed = JSON.parse(credential.toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      (parsed.auth_mode != null && parsed.auth_mode !== 'chatgpt') || !parsed.tokens ||
      typeof parsed.tokens.access_token !== 'string' || !parsed.tokens.access_token ||
      typeof parsed.tokens.refresh_token !== 'string' || !parsed.tokens.refresh_token ||
      typeof parsed.tokens.id_token !== 'string' || !parsed.tokens.id_token || parsed.OPENAI_API_KEY ||
      parsed.agent_identity != null || parsed.personal_access_token != null ||
      parsed.bedrock_api_key != null || parsed.bedrock_access_keys != null)
    throw new Error('Provider login unavailable');
}

function normalizeCustomerCodexCredential(credential: Buffer): Buffer {
  assertChatGPTCredential(credential);
  const parsed = JSON.parse(credential.toString('utf8'));
  const tokens = parsed.tokens;
  if ([tokens.access_token, tokens.refresh_token, tokens.id_token].some(value =>
    !value.trim() || value.length > 65536) ||
    (tokens.account_id != null && (typeof tokens.account_id !== 'string' || !tokens.account_id || tokens.account_id.length > 256)) ||
    (parsed.last_refresh != null && (typeof parsed.last_refresh !== 'string' || !Number.isFinite(Date.parse(parsed.last_refresh)))))
    throw new Error('Provider login unavailable');
  return Buffer.from(JSON.stringify({ auth_mode: 'chatgpt', tokens: {
    access_token: tokens.access_token, refresh_token: tokens.refresh_token, id_token: tokens.id_token,
    ...(tokens.account_id != null ? { account_id: tokens.account_id } : {}),
  }, ...(parsed.last_refresh != null ? { last_refresh: parsed.last_refresh } : {}) }));
}

/** Only called after native user consent. Fixed path; no renderer paths or keychain enumeration. */
async function importExistingProviderFile(options: {
  home: string; provider: 'codex' | 'grok' | 'gemini' | 'claude'; assertOwner: () => Promise<unknown>; signal: AbortSignal;
}): Promise<Buffer> {
  let credential: Buffer | undefined;
  let handle: number | undefined;
  try {
    await options.assertOwner();
    if (process.platform !== 'darwin' || options.signal.aborted || !path.isAbsolute(options.home))
      throw new Error('Provider login unavailable');
    const home = fs.realpathSync(options.home);
    const directory = path.join(home, { codex: '.codex', grok: '.grok', gemini: '.gemini', claude: '.claude' }[options.provider]);
    const directoryStat = fs.lstatSync(directory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() ||
        directoryStat.uid !== process.getuid?.() || (directoryStat.mode & 0o022) !== 0 ||
        fs.realpathSync(directory) !== directory)
      throw new Error('Provider login unavailable');
    const file = path.join(directory, options.provider === 'claude' ? '.credentials.json' : options.provider === 'gemini' ? 'oauth_creds.json' : 'auth.json');
    handle = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(handle);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.nlink !== 1 ||
        (stat.mode & 0o077) !== 0 || stat.size < 1 || stat.size > (options.provider === 'claude' ? 65536 : 1024 * 1024))
      throw new Error('Provider login unavailable');
    credential = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < credential.length) {
      const count = fs.readSync(handle, credential, offset, credential.length - offset, offset);
      if (!count) throw new Error('Provider login unavailable');
      offset += count;
    }
    const after = fs.fstatSync(handle), leaf = fs.lstatSync(file), parent = fs.lstatSync(directory);
    const stamp = (value: fs.Stats) => [value.dev, value.ino, value.size, value.mtimeMs,
      value.ctimeMs, value.uid, value.mode, value.nlink].join(':');
    if (stamp(after) !== stamp(stat) || stamp(leaf) !== stamp(stat) ||
        stamp(parent) !== stamp(directoryStat) || fs.realpathSync(file) !== file ||
        fs.realpathSync(directory) !== directory)
      throw new Error('Provider login unavailable');
    if (options.provider === 'codex') assertChatGPTCredential(credential);
    else if (options.provider === 'claude') assertClaudeCredential(credential);
    else if (options.provider === 'gemini') normalizeCustomerGeminiCredential(credential).fill(0);
    else normalizeGrokCredential(credential);
    await options.assertOwner();
    if (options.signal.aborted) throw new Error('Provider login cancelled');
    return credential;
  } catch {
    credential?.fill(0);
    throw new Error('Existing provider login unavailable');
  } finally { if (handle !== undefined) fs.closeSync(handle); }
}


function assertClaudeCredential(credential: Buffer): void {
  if (credential.length > 65536) throw new Error('Provider login unavailable');
  const parsed = JSON.parse(credential.toString('utf8'));
  const oauth = parsed?.claudeAiOauth;
  if (!oauth || typeof oauth.accessToken !== 'string' || !oauth.accessToken ||
      typeof oauth.refreshToken !== 'string' || !oauth.refreshToken ||
      !Number.isFinite(oauth.expiresAt) || !Array.isArray(oauth.scopes) ||
      oauth.scopes.length > 32 || !oauth.scopes.every((scope: unknown) => typeof scope === 'string' && scope.length < 256) ||
      parsed.apiKey || parsed.primaryApiKey || parsed.ANTHROPIC_API_KEY)
    throw new Error('Provider login unavailable');
}

export async function importExistingCustomerCodex(options: {
  home: string; assertOwner: () => Promise<unknown>; signal: AbortSignal;
}): Promise<Buffer> {
  await options.assertOwner();
  if (process.platform !== 'darwin' || !path.isAbsolute(options.home) || options.signal.aborted)
    throw new Error('Provider login unavailable');
  const home = fs.realpathSync(options.home);
  const directory = path.join(home, '.codex');
  let filePresent = false;
  try { fs.lstatSync(path.join(directory, 'auth.json')); filePresent = true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Provider login unavailable'); }
  // An unreadable, malformed or symlinked file never triggers a different store.
  // Only absence admits the exact default CLI keyring item; custom stores are not searched.
  const original = filePresent ? await importExistingProviderFile({ ...options, provider: 'codex' }) :
    await readDefaultProviderKeychain({ ...options, provider: 'codex' });
  if (!original) throw new Error('Existing Codex login unavailable');
  try {
    if (!filePresent) {
      try {
        fs.lstatSync(path.join(directory, 'auth.json'));
        throw new Error('Codex credential store changed');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Codex credential store changed');
      }
    }
    await options.assertOwner();
    if (options.signal.aborted) throw new Error('Provider login cancelled');
    return normalizeCustomerCodexCredential(original);
  } finally { original.fill(0); }
}

/** Only the default xAI OAuth issuer is supported; no API keys or MCP records. */
function normalizeGrokCredential(credential: Buffer) {
  const parsed = JSON.parse(credential.toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Provider login unavailable');
  const records = ['https://auth.x.ai', 'https://auth.x.ai/'].filter(key => Object.hasOwn(parsed, key));
  if (records.length > 1) throw new Error('Provider login unavailable');
  const record = records.length ? parsed[records[0]] : parsed;
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Provider login unavailable');
  // Top-level credentials are admitted only when they identify the default issuer
  // or have no issuer field, matching the existing official default-file layout.
  if (!records.length && (Object.keys(parsed).some(key => key.startsWith('http')) ||
      (record.issuer !== undefined && !['https://auth.x.ai', 'https://auth.x.ai/'].includes(record.issuer))))
    throw new Error('Provider login unavailable');
  const tokens = record.tokens ?? record;
  if (!tokens || typeof tokens !== 'object' || Array.isArray(tokens)) throw new Error('Provider login unavailable');
  const key = tokens.key ?? tokens.access_token;
  const refresh = tokens.refresh_token ?? record.refresh_token;
  const expires = tokens.expires_at ?? record.expires_at;
  const client = record.oidc_client_id ?? record.client_id;
  if (typeof key !== 'string' || !key.trim() || key.length > 65536 || /^xai[-_]/i.test(key) ||
      typeof refresh !== 'string' || !refresh.trim() || refresh.length > 65536 ||
      (expires !== undefined && (typeof expires !== 'string' || !Number.isFinite(Date.parse(expires)))) ||
      (client !== undefined && (typeof client !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(client))))
    throw new Error('Provider login unavailable');
  return { 'https://auth.x.ai': { key, refresh_token: refresh,
    ...(expires !== undefined ? { expires_at: expires } : {}),
    ...(client !== undefined ? { oidc_client_id: client } : {}),
  } };
}

export async function importExistingCustomerGrok(options: {
  home: string; assertOwner: () => Promise<unknown>; signal: AbortSignal;
}): Promise<Buffer> {
  const original = await importExistingProviderFile({ ...options, provider: 'grok' });
  try { return Buffer.from(JSON.stringify(normalizeGrokCredential(original))); }
  finally { original.fill(0); }
}

export function normalizeCustomerGeminiCredential(credential: Buffer): Buffer {
  if (!credential.length || credential.length > 65536) throw new Error('Gemini login unavailable');
  const parsed = JSON.parse(credential.toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      typeof parsed.access_token !== 'string' || !parsed.access_token ||
      typeof parsed.refresh_token !== 'string' || !parsed.refresh_token ||
      !Number.isFinite(parsed.expiry_date) || (parsed.type !== undefined && parsed.type !== 'authorized_user') ||
      parsed.private_key || parsed.api_key || parsed.GEMINI_API_KEY || parsed.GOOGLE_API_KEY)
    throw new Error('Gemini login unavailable');
  return Buffer.from(JSON.stringify({ access_token: parsed.access_token, refresh_token: parsed.refresh_token,
    expiry_date: parsed.expiry_date,
    ...(typeof parsed.scope === 'string' ? { scope: parsed.scope } : {}),
    ...(typeof parsed.token_type === 'string' ? { token_type: parsed.token_type } : {}),
    ...(typeof parsed.id_token === 'string' ? { id_token: parsed.id_token } : {}),
  }));
}

export async function importExistingCustomerGemini(options: {
  home: string; assertOwner: () => Promise<unknown>; signal: AbortSignal;
}): Promise<Buffer> {
  const original = await importExistingProviderFile({ ...options, provider: 'gemini' });
  try { return normalizeCustomerGeminiCredential(original); }
  finally { original.fill(0); }
}

/** Exact default CLI item only. No enumeration, shell or diagnostic output. */
async function readDefaultProviderKeychain(options: {
  home: string; provider: 'codex' | 'claude'; assertOwner: () => Promise<unknown>; signal: AbortSignal;
}): Promise<Buffer | null> {
  await options.assertOwner();
  if (process.platform !== 'darwin' || !path.isAbsolute(options.home) || options.signal.aborted)
    throw new Error('Provider login unavailable');
  const home = fs.realpathSync(options.home);
  let service = 'Claude Code-credentials';
  let account = os.userInfo().username;
  if (options.provider === 'codex') {
    const directory = path.join(home, '.codex');
    try {
      const stat = fs.lstatSync(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() ||
          (stat.mode & 0o022) || fs.realpathSync(directory) !== directory)
        throw new Error('Provider login unavailable');
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Provider login unavailable'); }
    // Codex direct keyring storage binds its account to canonical CODEX_HOME.
    service = 'Codex Auth';
    account = 'cli|' + createHash('sha256').update(directory).digest('hex').slice(0, 16);
  }
  const lifetime = new AbortController();
  const abort = () => lifetime.abort();
  options.signal.addEventListener('abort', abort, { once: true });
  if (options.signal.aborted) abort();
  let checking = false;
  const ownerTimer = setInterval(() => {
    if (checking) return;
    checking = true;
    void options.assertOwner().catch(abort).finally(() => { checking = false; });
  }, 1000);
  const timeout = setTimeout(abort, 60000);
  const chunks: Buffer[] = [];
  try {
    const credential = await new Promise<Buffer | null>((resolve, reject) => {
      const child = spawn('/usr/bin/security', ['find-generic-password', '-s', service,
        '-a', account, '-w'], {
        shell: false, stdio: ['ignore', 'pipe', 'ignore'], signal: lifetime.signal,
        env: { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' },
      });
      let size = 0; let failed = false;
      let kill: ReturnType<typeof setTimeout> | undefined;
      const stop = () => { kill = setTimeout(() => child.kill('SIGKILL'), 2000); };
      lifetime.signal.addEventListener('abort', stop, { once: true });
      child.stdout.on('data', bytes => {
        size += bytes.length;
        if (size > 65536) { bytes.fill(0); failed = true; lifetime.abort(); }
        else chunks.push(bytes);
      });
      child.on('error', () => { failed = true; });
      child.once('close', code => {
        lifetime.signal.removeEventListener('abort', stop);
        if (kill) clearTimeout(kill);
        if (failed || lifetime.signal.aborted) reject(new Error('Provider login unavailable'));
        else if (code === 44) resolve(null); // Exact item absent; file fallback is permitted.
        else if (code !== 0 || !size) reject(new Error('Provider login unavailable'));
        else resolve(Buffer.concat(chunks));
      });
    });
    try {
      await options.assertOwner();
      if (lifetime.signal.aborted) throw new Error('Provider login cancelled');
      if (credential) {
        if (options.provider === 'codex') assertChatGPTCredential(credential);
        else assertClaudeCredential(credential);
      }
      return credential;
    } catch { credential?.fill(0); throw new Error('Provider login unavailable'); }
  } finally {
    clearTimeout(timeout); clearInterval(ownerTimer);
    options.signal.removeEventListener('abort', abort);
    for (const chunk of chunks) chunk.fill(0);
  }
}

export async function importExistingCustomerClaude(options: {
  home: string; assertOwner: () => Promise<unknown>; signal: AbortSignal;
}): Promise<Buffer> {
  const original = await readDefaultProviderKeychain({ ...options, provider: 'claude' }) ??
    await importExistingProviderFile({ ...options, provider: 'claude' });
  try {
    const oauth = JSON.parse(original.toString('utf8')).claudeAiOauth;
    // Copy only the Claude Code OAuth record, excluding other saved account data.
    return Buffer.from(JSON.stringify({ claudeAiOauth: {
      accessToken: oauth.accessToken, refreshToken: oauth.refreshToken,
      expiresAt: oauth.expiresAt, scopes: oauth.scopes,
      ...(typeof oauth.subscriptionType === 'string' ? { subscriptionType: oauth.subscriptionType } : {}),
      ...(typeof oauth.rateLimitTier === 'string' ? { rateLimitTier: oauth.rateLimitTier } : {}),
    } }));
  } finally { original.fill(0); }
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
  const windows=process.platform==='win32';
  if(!windows&&process.platform!=='darwin')throw Error('Native Codex sign-in required');
  const systemRoot=process.env.SystemRoot;
  if(windows&&(!systemRoot||! /^[A-Za-z]:\\[^\r\n]+$/.test(systemRoot)))throw Error('Native Windows runtime required');
  const directory = windows ? path.join(options.root,'codex-login-'+randomUUID()) : fs.mkdtempSync(path.join(options.root, 'codex-login-'));
  if(windows)await ensureCustomerWindowsPrivateDirectory(directory,true);else fs.chmodSync(directory, 0o700);
  const home = path.join(directory, 'home');
  const codex = path.join(home, '.codex');
  if(windows){await ensureCustomerWindowsPrivateDirectory(home,true);await ensureCustomerWindowsPrivateDirectory(codex,true);}
  else fs.mkdirSync(codex, { recursive: true, mode: 0o700 });
  const cancellation = new AbortController();
  const abort = () => cancellation.abort();
  options.signal.addEventListener('abort', abort, { once: true });
  if(options.signal.aborted)abort();
  const timeout = windows ? undefined : setTimeout(abort, 4 * 60 * 1000);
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
  if(windows){
    Object.assign(env,{USERPROFILE:home,APPDATA:path.join(home,'AppData','Roaming'),LOCALAPPDATA:path.join(home,'AppData','Local'),
      SystemRoot:systemRoot,WINDIR:systemRoot,COMSPEC:path.join(systemRoot!,'System32','cmd.exe'),
      TEMP:directory,TMP:directory,PATH:path.join(systemRoot!,'System32')+';'+systemRoot});
  }
  const run = (args: string[]) => new Promise<void>((resolve, reject) => {
    if (cancellation.signal.aborted) return reject(new Error('Provider login cancelled'));
    const child = spawn(options.command.command, [...options.command.args, ...args], {
      cwd: home, env, stdio: 'ignore', shell: false, windowsHide: true, signal: cancellation.signal,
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
    const loginConfig = ['--config', 'cli_auth_credentials_store="file"', '--config', 'forced_login_method="chatgpt"'];
    await run([...loginConfig, 'login']);
    await run([...loginConfig, 'login', 'status']);
    await options.assertOwner();
    if (cancellation.signal.aborted) throw new Error('Provider login cancelled');
    const file=path.join(codex,'auth.json');
    const assertPrivateWindowsFile=async()=>{
      if(!windows)return;
      const proof=await runCustomerWindowsVerification(String.raw`
$ErrorActionPreference='Stop';$r=[Console]::In.ReadToEnd()|ConvertFrom-Json
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$item=Get-Item -LiteralPath $r.file -Force;$acl=Get-Acl -LiteralPath $r.file
if($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid){throw 'Private OAuth file required'}
foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -notin @($sid,'S-1-5-18')){throw 'Private OAuth file required'}}
[Console]::Write('private')`,{file});
      if(proof!=='private')throw Error('Private OAuth file required');
    };
    await assertPrivateWindowsFile();
    const handle = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let credential: Buffer | undefined;
    try {
      const stat = fs.fstatSync(handle);
      if (!stat.isFile() || (!windows&&(stat.uid !== process.getuid?.() || (stat.mode & 0o077))) || stat.nlink !== 1 || stat.size < 1 || stat.size > 1024 * 1024)
        throw new Error('Provider login unavailable');
      credential = fs.readFileSync(handle);
      const after=fs.fstatSync(handle),leaf=fs.lstatSync(file);
      if([after,leaf].some(value=>value.ino!==stat.ino||value.dev!==stat.dev||value.size!==stat.size||value.mtimeMs!==stat.mtimeMs||value.ctimeMs!==stat.ctimeMs)||fs.realpathSync(file).toLowerCase()!==file.toLowerCase())throw Error('Provider login changed');
      await assertPrivateWindowsFile();await options.assertOwner();
      if(cancellation.signal.aborted)throw Error('Provider login cancelled');
      return normalizeCustomerCodexCredential(credential);
    } catch {
      credential?.fill(0);
      throw new Error('Provider login unavailable');
    } finally { credential?.fill(0); fs.closeSync(handle); }
  } finally {
    clearTimeout(timeout);
    clearInterval(ownerTimer);
    options.signal.removeEventListener('abort', abort);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
