import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { app, BrowserWindow, safeStorage, shell } from 'electron';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { PathManager } from '../api/src/utils/path-manager';
import { getVenvPythonPath } from '../api/src/utils/python-env';
import { ensureModelPythonRuntime } from '../api/src/utils/model-python-runtime';
import { LocalAccountVault } from '../../host-setup-shared/src/native/local-account-vault';
import { assertDirectory, assertFile, createPrivateDirectory } from '../../host-setup-shared/src/native/oauth-proxy-filesystem.cjs';
import { LocalAccountKeyStore } from './local-account-key-store';
import { nativeInferenceBinding } from './native-inference-binding';
import { mountLocalModelConnection } from '@aglit-ai/runtime-api/node/providers/local-model-connections';
import { createLiteLLMAccountTransport } from '@aglit-ai/runtime-api/node/providers/litellm-account-transport';
import type { LocalModelConnection } from '@aglit-ai/runtime-api/node/providers/model-connection-service';

/**
 * Computer Use sign-in for providers that need no provider CLI. Each flow opens the
 * provider's own page in this computer's browser; tokens stay in native custody and
 * never cross the model tool. Accounts appear through the normal model catalog.
 */
export type ComputerUseOAuthProvider = 'grok' | 'muse' | 'claude' | 'antigravity';
/** Providers signed in and refreshed by the bundled OAuth helper. Muse and Claude are served
 * through LiteLLM; Antigravity has no such route, so the helper itself serves its requests. */
type LibraryProvider = 'muse' | 'claude' | 'antigravity';
const LIBRARY: Record<LibraryProvider, { label: string; litellm?: 'meta' | 'anthropic' }> = {
  muse: { label: 'Muse', litellm: 'meta' },
  claude: { label: 'Claude', litellm: 'anthropic' },
  antigravity: { label: 'Antigravity' },
};

const GROK_ISSUER = 'https://auth.x.ai';
// The official Grok client; createOriginalGrokCredentialReader refreshes with it.
const GROK_CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828';
const SIGN_IN_MS = 10 * 60_000;
const active = new Map<ComputerUseOAuthProvider, AbortController>();

type Owner = { ownerId: string; sessionId: string };
async function modelOwner(storage: FileStorageManager) {
  const { currentModelOwner } = await import('../api/src/services/provider/user-model-connections');
  const owner: Owner = await currentModelOwner(storage);
  const assertOwner = async () => {
    const current = await currentModelOwner(storage);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Model account owner changed');
  };
  return { owner, assertOwner };
}

/** One sign-in per provider; a new request replaces an abandoned one. */
function claim(provider: ComputerUseOAuthProvider) {
  active.get(provider)?.abort();
  const controller = new AbortController();
  active.set(provider, controller);
  const timer = setTimeout(() => controller.abort(), SIGN_IN_MS + 60_000);
  const release = () => { clearTimeout(timer); if (active.get(provider) === controller) active.delete(provider); };
  return { signal: controller.signal, release };
}

export async function startComputerUseOAuthSignIn(storage: FileStorageManager, provider: ComputerUseOAuthProvider,
  assertCaller: () => Promise<unknown>): Promise<void> {
  if (provider === 'grok') return startGrok(storage, assertCaller);
  if (provider === 'muse' || provider === 'claude') return startLibrarySignIn(storage, provider, assertCaller);
  // Without the bundled helper (older builds), Antigravity's own app signs in.
  if (provider === 'antigravity') return computerUseOAuthLibraryAvailable() ? startLibrarySignIn(storage, provider, assertCaller) : openAntigravity();
  throw Error('Sign-in unavailable for this provider');
}

// ── Grok ──────────────────────────────────────────────────────────────────────
// Writes the same record shape the Grok CLI keeps, so the existing discovery,
// refresh and inference path for Grok accounts picks it up unchanged.

const jwtClaims = (token: string) => {
  try { return JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>; }
  catch { return {}; }
};

async function writeGrokRecord(home: string, name: string, record: Record<string, unknown>) {
  const files = require('./computer-use-account-file.cjs') as {
    readComputerUseAccountCredential(home: string): Promise<Buffer>;
    rotateComputerUseAccountCredential(home: string, expected: Buffer, replacement: Buffer): Promise<void>;
  };
  const file = path.join(home, 'auth.json');
  if (!fs.existsSync(file)) {
    const bytes = Buffer.from(JSON.stringify({ [name]: record }, null, 2));
    try { fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600 }); } finally { bytes.fill(0); }
    return;
  }
  const expected = await files.readComputerUseAccountCredential(home);
  let replacement: Buffer | undefined;
  try {
    const value = JSON.parse(expected.toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Grok account file unavailable');
    replacement = Buffer.from(JSON.stringify({ ...value, [name]: record }, null, 2));
    await files.rotateComputerUseAccountCredential(home, Buffer.from(expected), replacement);
  } finally { expected.fill(0); replacement?.fill(0); }
}

async function startGrok(storage: FileStorageManager, assertCaller: () => Promise<unknown>) {
  const { assertOwner } = await modelOwner(storage);
  const live = async () => { await assertOwner(); await assertCaller(); };
  await live();
  const home = PathManager.getProviderHomes().grok.configDir;
  if (!fs.existsSync(home)) fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const { signal, release } = claim('grok');
  const { startGrokBrowserOAuth } = await import('../../model-proxy-service/src/grok-browser-oauth');
  let login: Awaited<ReturnType<typeof startGrokBrowserOAuth>>;
  try {
    login = await startGrokBrowserOAuth({ signal, assertOwner: live, async persistCredential(auth) {
      const value = JSON.parse(auth.toString('utf8'));
      const key = value.access_token as string;
      const sub = typeof value.sub === 'string' ? value.sub : jwtClaims(key).sub;
      if (typeof key !== 'string' || typeof value.refresh_token !== 'string' || typeof sub !== 'string' || !sub) throw Error('Grok sign-in did not complete');
      const expiresAt = typeof value.expired === 'string' ? value.expired
        : typeof jwtClaims(key).exp === 'number' ? new Date((jwtClaims(key).exp as number) * 1000).toISOString() : undefined;
      await live();
      await writeGrokRecord(home, 'aglit:' + createHash('sha256').update(GROK_ISSUER + '\0' + sub).digest('hex').slice(0, 24), {
        key, refresh_token: value.refresh_token, oidc_issuer: GROK_ISSUER, oidc_client_id: GROK_CLIENT_ID,
        ...(typeof value.id_token === 'string' ? { id_token: value.id_token } : {}),
        ...(typeof value.email === 'string' ? { email: value.email } : {}),
        ...(expiresAt ? { expires_at: expiresAt } : {}),
      });
    } });
  } catch (error) { release(); throw error; }
  try { await shell.openExternal(login.url); }
  catch (error) { await login.close().catch(() => undefined); release(); throw error; }
  // The callback listener stays up until the person finishes, cancels or the deadline passes.
  void (async () => {
    try { while (login.status() === 'waiting' && !signal.aborted) await new Promise(resolve => setTimeout(resolve, 1000)); }
    finally { await login.close().catch(() => undefined); release(); }
  })();
}

// ── Muse, Claude and Antigravity (bundled OAuth helper) ──────────────────────

const helperPlatform = () => process.platform === 'darwin' || process.platform === 'win32';
const accountsRoot = () => path.join(app.getPath('userData'), 'computer-use-oauth-accounts');

/** Windows has no Unix modes: the helper and vault require directories owned by
 * this user with access limited to it and SYSTEM, as the Host app's Windows flow does. */
function ensurePrivateDirectory(file: string) {
  if (process.platform !== 'win32') { fs.mkdirSync(file, { recursive: true, mode: 0o700 }); return; }
  try { assertDirectory(file); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; createPrivateDirectory(file); }
}

/** The vault key, sealed with Electron safeStorage (DPAPI) in the private accounts folder. */
function windowsVaultKey(root: string): Buffer {
  if (!safeStorage.isEncryptionAvailable()) throw Error('Protected account storage is unavailable on this computer');
  const file = path.join(root, 'vault-key.dpapi');
  if (!fs.existsSync(file)) {
    const fresh = randomBytes(32);
    try { fs.writeFileSync(file, safeStorage.encryptString(JSON.stringify({ kind: 'computer-use-windows-oauth-key-v1', key: fresh.toString('base64') })), { flag: 'wx' }); }
    finally { fresh.fill(0); }
  }
  assertFile(file);
  if (fs.statSync(file).size > 4096) throw Error('Protected account key unavailable');
  const record = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
  if (!record || Object.keys(record).sort().join(',') !== 'key,kind' || record.kind !== 'computer-use-windows-oauth-key-v1' ||
      typeof record.key !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(record.key)) throw Error('Protected account key unavailable');
  return Buffer.from(record.key, 'base64');
}

let vault: LocalAccountVault | undefined;
function protectedVault() {
  if (vault) return vault;
  if (!helperPlatform() || !app.isReady()) throw Error('Sign-in on this computer needs the Aglit desktop app');
  const root = accountsRoot();
  if (process.platform === 'win32') {
    ensurePrivateDirectory(root);
    const key = windowsVaultKey(root);
    try { vault = new LocalAccountVault(path.join(root, 'accounts'), key, {}, { ensureDirectory: ensurePrivateDirectory, assertDirectory, assertFile }); }
    catch (error) { key.fill(0); throw error; }
    return vault;
  }
  const key = new LocalAccountKeyStore(root, safeStorage).initialize();
  try { vault = new LocalAccountVault(path.join(root, 'accounts'), key, {}); }
  catch (error) { key.fill(0); throw error; }
  return vault;
}

const oauthLibraryPath = () => path.join(process.resourcesPath, 'cli-proxy-api', process.platform === 'win32' ? 'cli-proxy-api.exe' : 'cli-proxy-api');
/** The bundled helper is signed with this app's own Developer ID, which differs
 * from the Host app's publisher. Require that same team; unsigned builds keep
 * the library default and stay unavailable. */
let publisherRequirement: Promise<string | undefined> | undefined;
const appPublisherRequirement = () => publisherRequirement ??= process.platform !== 'darwin' ? Promise.resolve(undefined)
  : new Promise(resolve => execFile('/usr/bin/codesign', ['-dv', path.resolve(process.execPath, '../../..')],
    { timeout: 15000, maxBuffer: 65536, encoding: 'utf8' }, (error, _stdout, stderr) => {
      const team = !error && /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(stderr)?.[1];
      resolve(team ? `=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] and certificate leaf[field.1.2.840.113635.100.6.1.13] and certificate leaf[subject.OU] = "${team}"` : undefined);
    }));
/** The helper's private working folder; on Windows its access is restricted before first use. */
const profileRoot = () => {
  const root = path.join(accountsRoot(), 'oauth-profiles');
  if (process.platform === 'win32') { ensurePrivateDirectory(accountsRoot()); ensurePrivateDirectory(root); }
  else fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  return root;
};
/** Whether this app bundles the helper that signs in without a provider CLI. */
export const computerUseOAuthLibraryAvailable = () => helperPlatform() && fs.existsSync(oauthLibraryPath());

async function startLibrarySignIn(storage: FileStorageManager, provider: LibraryProvider, assertCaller: () => Promise<unknown>) {
  const { label } = LIBRARY[provider];
  const { owner, assertOwner } = await modelOwner(storage);
  const live = async () => { await assertOwner(); await assertCaller(); };
  await live();
  if (!fs.existsSync(oauthLibraryPath())) throw Error(`${label} sign-in needs the latest Aglit on this computer`);
  const accounts = protectedVault();
  const { signal, release } = claim(provider);
  const { customerOAuthAccount } = await import('../../host-app/electron/customer-oauth-account');
  // Return once the sign-in page is open; the flow keeps waiting for the person.
  let opened!: () => void;
  const ready = new Promise<void>(resolve => { opened = resolve; });
  const run = customerOAuthAccount({ provider, mode: 'connect', ownerId: owner.ownerId, vault: accounts, signal,
    executable: oauthLibraryPath(), profileRoot: profileRoot(), assertOwner: live,
    macPublisherRequirement: await appPublisherRequirement(),
    // Meta's fallback page needs a code; it is shown on this computer, where the person signs in.
    oauthWindow: () => BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().find(window => !window.isDestroyed()) ?? null,
    async openOAuthUrl(url) { await live(); await shell.openExternal(url); opened(); } });
  void run.then(() => { void prepareComputerUseOAuthConnections(storage).catch(() => undefined); },
    error => console.warn(`[ComputerUseOAuth] ${label} sign-in did not complete:`, error instanceof Error ? error.message : error))
    .finally(release);
  await Promise.race([ready, run.then(() => undefined)]);
}

// ── Antigravity ───────────────────────────────────────────────────────────────
// Antigravity models run through its own app; sign-in happens there.

async function openAntigravity() {
  const candidates = process.platform === 'darwin'
    ? ['/Applications/Antigravity.app', path.join(app.getPath('home'), 'Applications', 'Antigravity.app')] : [];
  const installed = candidates.find(candidate => fs.existsSync(candidate));
  if (installed) { const failure = await shell.openPath(installed); if (failure) throw Error('Couldn’t open Antigravity on this computer'); return; }
  await shell.openExternal('https://antigravity.google/download');
}

// ── Mounting signed-in OAuth accounts as chat models ─────────────────────────

let mounted: { ownerId: string; sessionId: string; signature: string; lifetime: AbortController } | undefined;

/** Mounts this owner's vault Muse, Claude and Antigravity accounts into the local model catalog. */
export async function prepareComputerUseOAuthConnections(storage: FileStorageManager) {
  if (!helperPlatform() || !app.isReady()) return;
  const root = accountsRoot();
  if (!fs.existsSync(root)) return;
  const { owner, assertOwner } = await modelOwner(storage);
  const accounts = protectedVault().list(owner.ownerId)
    .filter((account): account is typeof account & { provider: LibraryProvider } => Object.hasOwn(LIBRARY, account.provider))
    // A Claude subscription sign-in is refused by Anthropic outside Claude's own apps (429).
    // Claude models run through Claude Code on this computer instead (computer-use-claude-home.ts).
    .filter(account => account.provider !== 'claude');
  const signature = JSON.stringify(accounts.map(account => [account.provider, account.id, account.models]));
  if (mounted?.ownerId === owner.ownerId && mounted.sessionId === owner.sessionId && mounted.signature === signature) return;
  mounted?.lifetime.abort();
  const lifetime = new AbortController();
  mounted = { ...owner, signature, lifetime };
  const live = async () => { lifetime.signal.throwIfAborted(); await assertOwner(); lifetime.signal.throwIfAborted(); };
  for (const account of accounts) {
    if (account.provider === 'antigravity') { mountHelperServedAccount(owner.ownerId, account, lifetime.signal, live); continue; }
    const provider = account.provider, { label } = LIBRARY[provider], litellm = LIBRARY[provider].litellm!;
    const id = `local:${provider}:${account.id}`;
    const models = account.models.map(model => ({ id: model, name: model, provider }));
    const scope = { ownerId: owner.ownerId, accountId: account.id, provider };
    const readBinding = async () => {
      await live();
      let bytes = protectedVault().credential(owner.ownerId, account.id, provider);
      try {
        let binding = nativeInferenceBinding(scope, bytes, models);
        if ((binding.expiresAt ?? Infinity) <= Date.now() + 60_000) {
          bytes.fill(0);
          await refreshLibraryAccount(provider, owner.ownerId, account.id, live);
          bytes = protectedVault().credential(owner.ownerId, account.id, provider);
          binding = nativeInferenceBinding(scope, bytes, models);
        }
        await live();
        return binding;
      } finally { bytes.fill(0); }
    };
    const transport = createLiteLLMAccountTransport({ ownerId: owner.ownerId, accountId: account.id, provider: litellm,
      python: getVenvPythonPath('litellm'), prepare: ensureModelPythonRuntime, signal: lifetime.signal, assertOwner: live, readBinding });
    mountLocalModelConnection(owner.ownerId, id, async (): Promise<LocalModelConnection> => {
      let expiresAt: number | undefined, available = models.length > 0;
      try { expiresAt = (await readBinding()).expiresAt; } catch { available = false; }
      return { id, name: `${label} account`, kind: 'local', available, expiresAt, models, native_voice: false,
        credentialInfo: { email: null, location: 'Aglit protected accounts' },
        async readCredential(model) {
          if (!models.some(value => value.id === model)) throw Error(`${label} model unavailable`);
          return readBinding();
        },
        async dispatch(request, signal) {
          await live();
          if (!models.some(value => value.id === request.model)) throw Error(`${label} model unavailable`);
          return transport.dispatch(Buffer.from(JSON.stringify(request)), signal);
        } };
    }, lifetime.signal);
  }
}

/** Antigravity: the account's own helper serves its models and keeps its credential refreshed. */
function mountHelperServedAccount(ownerId: string, account: { id: string; models: string[] }, lifetime: AbortSignal, live: () => Promise<void>) {
  const id = `local:antigravity:${account.id}`;
  // Antigravity serves Gemini models, labelled like its app's own connection.
  const models = account.models.map(model => ({ id: model, name: model, provider: 'gemini' as const }));
  type Helper = Awaited<ReturnType<typeof import('../../model-proxy-service/src/oauth-proxy-library').startOAuthProxyLibrary>>;
  let helper: Promise<Helper> | undefined;
  const start = () => helper ??= (async () => {
    await live();
    const { startOAuthProxyLibrary } = await import('../../model-proxy-service/src/oauth-proxy-library');
    const credential = protectedVault().credential(ownerId, account.id, 'antigravity');
    try {
      return await startOAuthProxyLibrary({ provider: 'antigravity', executable: oauthLibraryPath(), profileRoot: profileRoot(),
        macPublisherRequirement: await appPublisherRequirement(), signal: lifetime, assertOwner: live, credential,
        async persistCredential(bytes) { await live(); protectedVault().rotate(ownerId, account.id, 'antigravity', bytes); } });
    } finally { credential.fill(0); }
  })().catch(error => { helper = undefined; throw error; });
  lifetime.addEventListener('abort', () => { void helper?.then(running => running.close()).catch(() => undefined); }, { once: true });
  mountLocalModelConnection(ownerId, id, async (): Promise<LocalModelConnection> => ({
    id, name: 'Antigravity account', kind: 'local', available: models.length > 0, models, native_voice: false,
    credentialInfo: { email: null, location: 'Aglit protected accounts' },
    async dispatch(request, signal) {
      await live();
      if (!models.some(value => value.id === request.model)) throw Error('Antigravity model unavailable');
      return (await start()).dispatch(Buffer.from(JSON.stringify(request)), signal);
    } }), lifetime);
}

const refreshing = new Map<string, Promise<void>>();
async function refreshLibraryAccount(provider: LibraryProvider, ownerId: string, accountId: string, live: () => Promise<void>) {
  const pending = refreshing.get(accountId);
  if (pending) return pending;
  const run = (async () => {
    const { startOAuthProxyLibrary } = await import('../../model-proxy-service/src/oauth-proxy-library');
    const controller = new AbortController();
    const credential = protectedVault().credential(ownerId, accountId, provider);
    let library: Awaited<ReturnType<typeof startOAuthProxyLibrary>> | undefined;
    try {
      library = await startOAuthProxyLibrary({ provider, executable: oauthLibraryPath(), profileRoot: profileRoot(),
        macPublisherRequirement: await appPublisherRequirement(), signal: controller.signal, assertOwner: live, credential,
        async persistCredential(bytes) { await live(); protectedVault().rotate(ownerId, accountId, provider, bytes); } });
      await library.refreshCredential();
      await library.persistRefresh();
    } finally {
      credential.fill(0);
      controller.abort();
      await library?.close().catch(() => undefined);
    }
  })().finally(() => { refreshing.delete(accountId); });
  refreshing.set(accountId, run);
  return run;
}
