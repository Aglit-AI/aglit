import { antigravityConnection } from '@aglit-ai/runtime-api/node/providers/antigravity-acp';
import { codexAccountQuotaAvailable, invalidateCodexAccountQuota } from './codex-account-quota';
import { unavailableModelAccount } from '../api/src/services/provider/model-account-unavailable';
import { createOriginalGrokCredentialReader } from '@aglit-ai/runtime-api/node/providers/original-grok-credential';
import { discoveredGrokConnection } from '@aglit-ai/runtime-api/node/providers/discovered-grok-connection';
import { nativeInferenceBinding } from './native-inference-binding';
import { mountLocalModelConnection } from '@aglit-ai/runtime-api/node/providers/local-model-connections';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import fs from 'node:fs';
import os from 'node:os';
import { grokCredentialEmail, modelCredentialEmail } from './model-credential-info';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { LocalModelConnection, ModelAccountQuotaSnapshot } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import { createLiteLLMAccountTransport } from '@aglit-ai/runtime-api/node/providers/litellm-account-transport';
import { CodexAccountAuthorizationError, readCodexAccountModels } from '../../model-proxy-service/src/codex-account-models';
import { getVenvPythonPath } from '../api/src/utils/python-env';
import { ensureModelPythonRuntime } from '../api/src/utils/model-python-runtime';
import { PathManager } from '../api/src/utils/path-manager';
import { codexVoicePlanEligible } from '@aglit-ai/runtime-api/provider/codex-voice';
import { codexSessionEmail, parseCustomerCodexSessionCredential } from './customer-codex-session';
import { prepareComputerUseClaudeHomeConnection } from './computer-use-claude-home';

const catalogs = new Map<string,{models:{id:string;name:string}[];until:number}>();
const catalogReads = new Map<string,Promise<{id:string;name:string}[]>>();

/** Read an explicitly connected private CLI home. Passive discovery never scans
 * homes or starts login. The native owner supplies and revalidates access. */
export async function localCodexModelConnection(ownerId: string, assertOwner: () => Promise<unknown>, imported?: { home: string; id: string; name: string; accountId?: string; email?: string }, accountLifetime?: AbortSignal, codexModel?: string): Promise<LocalModelConnection | null> {
  await assertOwner();
  const home = imported?.home ?? PathManager.getProviderHomes().codex.configDir;
  const file = path.join(home, 'auth.json');
  if (!fs.existsSync(file)) return null;
  let admittedIdentity: { accountId: string; email: string } | undefined;
  const readCredential = async (): Promise<Buffer> => {
    await assertOwner();
    const bytes: Buffer = await require('./computer-use-account-file.cjs').readComputerUseAccountCredential(home);
    try {
      await assertOwner();
      const tokens = parseCustomerCodexSessionCredential(bytes, admittedIdentity?.accountId ?? imported?.accountId);
      const email = codexSessionEmail(tokens);
      const expectedEmail = admittedIdentity?.email ?? imported?.email;
      if (!email || expectedEmail && email !== expectedEmail) throw Error('Original Codex account email changed');
      admittedIdentity ??= { accountId: tokens.account_id, email };
      return bytes;
    } catch (error) { bytes.fill(0); throw error; }
  };
  const revisionOf = (token: string) => createHash('sha256').update(token).digest('hex');
  const freshCredential = async (rejectedRevision?: string) => {
    await assertOwner(); const bytes = await readCredential();
    const identity = admittedIdentity;
    if (!identity) { bytes.fill(0); throw Error('Original Codex account identity unavailable'); }
    try {
      const { codexAccessTokenExpiresSoon } = await import('../../model-proxy-service/src/server');
      const tokens = parseCustomerCodexSessionCredential(bytes, identity.accountId);
      // A fresh credential is a read; only rotation needs the exclusive owner.
      if (!codexAccessTokenExpiresSoon(tokens.access_token) && revisionOf(tokens.access_token) !== rejectedRevision) {
        await assertOwner();
        return bytes;
      }
    } catch (error) { bytes.fill(0); throw error; }
    bytes.fill(0);
    const { acquireCustomerCodexSession } = await import('./customer-codex-session');
    const { acquireRetainedCustomerCodexSession } = await import('./customer-codex-session-lifetime');
    const directory = fs.lstatSync(home);
    let original = fs.lstatSync(file);
    const check = async () => {
      await assertOwner(); const current = fs.lstatSync(home);
      if (fs.realpathSync(home) !== home || current.dev !== directory.dev || current.ino !== directory.ino)
        throw Error('Original model account directory changed');
    };
    const dependencies = {
      home, binding: JSON.stringify([ownerId, identity.accountId, identity.email]),
      email: identity.email, legacyRoots: [], assertOwner: check,
      credential: async () => {
        const current=fs.lstatSync(file);if(current.dev!==original.dev||current.ino!==original.ino)throw Error('Model account changed');
        const bytes=await readCredential();
        try {const latest=fs.lstatSync(file);if(latest.dev!==original.dev||latest.ino!==original.ino)throw Error('Model account changed');return bytes;}
        catch(error){bytes.fill(0);throw error;}
      },
      rotateCredential(value: Buffer) { const temporary=path.join(home,'.aglit-credential-'+randomUUID());
        try { fs.writeFileSync(temporary,value,{flag:'wx',mode:0o600});const current=fs.lstatSync(file);
          if(current.dev!==original.dev||current.ino!==original.ino)throw Error('Model account changed');fs.renameSync(temporary,file);original=fs.lstatSync(file);
        } finally {if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
      } };
    const session = accountLifetime ? await acquireRetainedCustomerCodexSession(dependencies, accountLifetime)
      : await acquireCustomerCodexSession(dependencies);
    try {
      if (rejectedRevision) {
        const latest = await session.credential();
        try {
          const token = parseCustomerCodexSessionCredential(latest, identity.accountId).access_token;
          if (revisionOf(token) === rejectedRevision && !await session.refresh()) throw new CodexAccountAuthorizationError();
        } finally { latest.fill(0); }
      }
      return await session.credential();
    } finally { if (!accountLifetime) await session.close(); }
  };
  // Exact-model execution uses the saved account. Codex decides model access.
  let models: { id: string; name: string }[];
  if (codexModel) {
    models = [{ id: codexModel, name: codexModel }];
  } else {
    const credential = await freshCredential();
    try {
      const key=ownerId+':'+createHash('sha256').update(credential).digest('hex');
      const cached=catalogs.get(key);
      if(cached&&cached.until>Date.now())models=cached.models;
      else {
        let pending=catalogReads.get(key);
        if(!pending){const bytes=Buffer.from(credential);pending=readCodexAccountModels(bytes,AbortSignal.timeout(15000),assertOwner)
          .catch(async error => {
            if (!(error instanceof CodexAccountAuthorizationError)) throw error;
            const rejected = parseCustomerCodexSessionCredential(bytes, admittedIdentity!.accountId);
            const renewed = await freshCredential(revisionOf(rejected.access_token));
            try { return await readCodexAccountModels(renewed, AbortSignal.timeout(15000), assertOwner); }
            finally { renewed.fill(0); }
          })
          .then(view=>{if(catalogs.size>=32)catalogs.delete(catalogs.keys().next().value!);catalogs.set(key,{models:view.models,until:Date.now()+60000});return view.models})
          .finally(()=>{bytes.fill(0);catalogReads.delete(key)});catalogReads.set(key,pending);}
        try { models = await pending; }
        catch (error) {
          await assertOwner();
          // Catalog metadata does not authorize inference. Keep the last verified
          // model list through a transport outage; credentials are checked below.
          if (!cached || error instanceof CodexAccountAuthorizationError) throw error;
          models = cached.models;
        }
      }
    }
    finally { credential.fill(0); }
  }
  await assertOwner();
  const lifetime = new AbortController();
  const accountId = imported?.id ?? 'original-codex';
  const readBinding = async () => {
    await assertOwner(); const credential = await freshCredential();
    try {
      const auth = JSON.parse(credential.toString('utf8')), tokens = auth?.tokens;
      if (auth.OPENAI_API_KEY || typeof tokens?.access_token !== 'string' || !tokens.access_token ||
          typeof tokens.account_id !== 'string' || !tokens.account_id || imported?.accountId && tokens.account_id !== imported.accountId) throw Error('ChatGPT account required');
      return { ownerId, accountId, provider: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex',
        apiKey: tokens.access_token, upstreamAccountId: tokens.account_id,
        models: models.map(value => ({ id: value.id, gatewayModel: value.id })) };
    } finally { credential.fill(0); }
  };
  const readAccount = async () => {
      let binding = await readBinding();
      let quota: ModelAccountQuotaSnapshot | undefined;
      const available = models.length > 0 && await codexAccountQuotaAvailable(binding, assertOwner, sample => { quota = sample; }, async () => {
        const renewed = await freshCredential(revisionOf(binding.apiKey));
        try {
          const token = parseCustomerCodexSessionCredential(renewed, binding.upstreamAccountId).access_token;
          binding = { ...binding, apiKey: token };
          return token;
        }
        finally { renewed.fill(0); }
      });
      let expiresAt: number | undefined;
      try { const claims = JSON.parse(Buffer.from(binding.apiKey.split('.')[1], 'base64url').toString('utf8'));
        if (typeof claims.exp === 'number' && Number.isFinite(claims.exp)) expiresAt = claims.exp * 1000;
      } catch { /* Claims only determine skipping, never admission. */ }
      return { ownerId, id: accountId, revision: revisionOf(binding.apiKey),
        available, expiresAt, quota, upstreamAccountId: binding.upstreamAccountId, models: models.map(value => value.id) };
  };
  const account = await readAccount();
  // Derive both display features from the same fresh read. On Windows a
  // separate file read also waits for two more native ownership checks.
  const infoBytes = await freshCredential();
  let nativeVoice = false;
  let email: string | null = null, accountKey: string | undefined, quota: ModelAccountQuotaSnapshot | undefined;
  try {
    const auth = JSON.parse(infoBytes.toString('utf8'));
    email = admittedIdentity?.email ?? null;
    accountKey = require('@aglit-ai/runtime-api/provider/model-account-identity').modelAccountKey(ownerId,'codex',auth);
    if (auth?.tokens?.account_id === account.upstreamAccountId) quota = account.quota;
    try {
      // Presentation follows the freshly fetched access token, with the matching ID token as fallback.
      // The broker still revalidates the original account before starting voice.
      if (!auth.OPENAI_API_KEY && typeof auth.tokens?.access_token === 'string') {
        const claims = JSON.parse(Buffer.from(auth.tokens.access_token.split('.')[1], 'base64url').toString('utf8'));
        let plan = claims?.['https://api.openai.com/auth']?.chatgpt_plan_type;
        if (plan == null && auth.tokens.id_token) {
          const idClaims = JSON.parse(Buffer.from(auth.tokens.id_token.split('.')[1], 'base64url').toString('utf8'));
          plan = idClaims?.['https://api.openai.com/auth']?.chatgpt_plan_type;
        }
        nativeVoice = codexVoicePlanEligible(plan);
      }
    } catch { /* Unknown account plans do not advertise voice. */ }
  } finally { infoBytes.fill(0); }
  await assertOwner();
  return { credentialInfo: { email, location: file }, account_key:accountKey, id: imported?.id ?? 'local:codex', name: imported?.name ?? 'Local Codex account', kind: 'local', available: models.length > 0 && account.available && (account.expiresAt ?? Infinity) > Date.now(),
    accountRevision: account.revision, expiresAt: account.expiresAt, native_voice: nativeVoice,
    ...(quota ? { quota } : {}),
    models: models.map(value => ({ ...value, provider: 'codex' })),
    async readCredential(model) {
      await assertOwner(); const account = await readAccount(); const binding = await readBinding();
      if (!account.available || !binding.models.some(value => value.id === model) || (account.expiresAt ?? Infinity) <= Date.now()) throw Error('Current Codex credential unavailable');
      return { ...binding, expiresAt: account.expiresAt };
    },
    async dispatch(request, signal) {
      await assertOwner();
      if (!models.some(value => value.id === request.model) || signal.aborted) throw Error('Model unavailable for this account');
      const current = await readAccount();
      if (!current.available) return unavailableModelAccount(current.quota);
      const transport = createLiteLLMAccountTransport({ ownerId, accountId, provider: 'codex',
        python: getVenvPythonPath('litellm'), prepare: ensureModelPythonRuntime, signal: lifetime.signal, assertOwner, readBinding });
      try {
        const body = Buffer.from(JSON.stringify(request));
        let result = await transport.dispatch(body, signal);
        if (result.response.status === 401 && result.rejectedRevision) {
          await result.release();
          signal.throwIfAborted();
          const renewed = await freshCredential(result.rejectedRevision);
          renewed.fill(0);
          result = await transport.dispatch(body, signal);
        }
        if (result.response.status === 429) invalidateCodexAccountQuota(ownerId, accountId, current.upstreamAccountId);
        // Return failures to the owning pool so it can rotate before exposing a stream.
        return { response: result.response, release: async () => { try { await result.release(); } finally { transport.close(); } } };
      } catch (error) { transport.close(); throw error; }
    } };
}

async function codexCredentialInfo(home: string, assertOwner: () => Promise<unknown>) {
  let bytes: Buffer | undefined;
  try {
    bytes = await require('./computer-use-account-file.cjs').readComputerUseAccountCredential(home);
    await assertOwner();
    return { email: modelCredentialEmail(JSON.parse(bytes!.toString('utf8'))), location: path.join(home, 'auth.json') };
  } catch { return undefined; }
  finally { bytes?.fill(0); }
}

type DiscoveredGrokAccount = { home: string; record: string; id: string; accountId: string };
let grokDiscovery: { ownerId: string; sessionId: string; accounts: Map<string, { home: string; stop: AbortController; unmount(): void }> } | undefined;
async function prepareComputerUseGrokConnections(storage: FileStorageManager, owner: { ownerId: string; sessionId: string }) {
  const { currentModelOwner } = await import('../api/src/services/provider/user-model-connections');
  if (grokDiscovery && (grokDiscovery.ownerId !== owner.ownerId || grokDiscovery.sessionId !== owner.sessionId)) {
    for (const entry of grokDiscovery.accounts.values()) { entry.stop.abort(); entry.unmount(); }
    grokDiscovery = undefined;
  }
  const discovery = grokDiscovery ??= { ownerId: owner.ownerId, sessionId: owner.sessionId, accounts: new Map() };
  const assertOwner = async () => {
    const current = await currentModelOwner(storage);
    if (grokDiscovery !== discovery || current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId)
      throw Error('Original Grok account owner changed');
  };
  await assertOwner();
  // Only the native resolver and the original user's standard CLI home. No
  // arbitrary-directory scan, credential import, login or permission mutation.
  const homes = [PathManager.getProviderHomes().grok.configDir];
  const examined = new Set<string>();
  const found: DiscoveredGrokAccount[] = [];
  for (const home of homes) {
    let bytes: Buffer | undefined;
    try {
      bytes = await require('./computer-use-account-file.cjs').readComputerUseAccountCredential(home);
      await assertOwner();
      const value = JSON.parse(bytes!.toString('utf8'));
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      examined.add(home);
      for (const [record, credential] of Object.entries(value) as [string, { key?: unknown; oidc_issuer?: unknown }][]) {
        if (typeof credential?.key !== 'string' || credential.oidc_issuer !== 'https://auth.x.ai') continue;
        const accountId = createHash('sha256').update(JSON.stringify([home, record])).digest('hex').slice(0, 24);
        found.push({ home, record, accountId, id: 'local:grok:' + accountId });
      }
    } catch { await assertOwner(); }
    finally { bytes?.fill(0); }
  }
  for (const [id, entry] of discovery.accounts) if (examined.has(entry.home) && !found.some(value => value.id === id)) {
    entry.stop.abort(); entry.unmount(); discovery.accounts.delete(id);
  }
  for (const account of found) if (!discovery.accounts.has(account.id)) {
    const stop = new AbortController();
    const freshCredential = createOriginalGrokCredentialReader({ record: account.record,
      assertOwner: async () => { await assertOwner(); stop.signal.throwIfAborted(); },
      read: () => require('./computer-use-account-file.cjs').readComputerUseAccountCredential(account.home),
      rotate: async (expected, replacement) => {
        await assertOwner(); stop.signal.throwIfAborted();
        await require('./computer-use-account-file.cjs').rotateComputerUseAccountCredential(account.home, expected, replacement);
      },
    });
    const readBinding = async () => {
      await assertOwner(); stop.signal.throwIfAborted();
      const bytes = await freshCredential();
      let selected: Buffer | undefined;
      try {
        const credential = JSON.parse(bytes.toString('utf8'))[account.record];
        if (!credential || credential.oidc_issuer !== 'https://auth.x.ai') throw Error('Original Grok account unavailable');
        selected = Buffer.from(JSON.stringify({ [account.record]: credential }));
        const result = nativeInferenceBinding({ ownerId: owner.ownerId, accountId: account.accountId, provider: 'grok' }, selected, []);
        await assertOwner(); return result;
      } finally { bytes.fill(0); selected?.fill(0); }
    };
    let identityLookup: { revision: string; until: number; pending: Promise<string | null> } | undefined;
    const readEmail = async (accessToken: string) => {
      let bytes: Buffer | undefined;
      try {
        await assertOwner();
        bytes = await require('./computer-use-account-file.cjs').readComputerUseAccountCredential(account.home);
        const credential = JSON.parse(bytes!.toString('utf8'))[account.record];
        await assertOwner();
        stop.signal.throwIfAborted();
        if (credential?.key !== accessToken) return null;
        const email = modelCredentialEmail(credential);
        if (email) return email;
        const revision = createHash('sha256').update(accessToken).digest('hex');
        if (identityLookup?.revision !== revision || identityLookup.until <= Date.now()) {
          identityLookup = { revision, until: Date.now() + 60000, pending: grokCredentialEmail(accessToken) };
        }
        const selected = identityLookup;
        const verified = await selected.pending;
        await assertOwner();
        stop.signal.throwIfAborted();
        return identityLookup === selected ? verified : null;
      } catch {
        await assertOwner();
        return null;
      } finally { bytes?.fill(0); }
    };
    const read = discoveredGrokConnection({ ...owner, ...account, assertOwner, readBinding, readEmail,
      credentialLocation: path.join(account.home, 'auth.json'), signal: stop.signal,
      python: getVenvPythonPath('litellm'), prepare: ensureModelPythonRuntime });
    const unmount = mountLocalModelConnection(owner.ownerId, account.id, async () => {
      try { return await read(); }
      catch (error) { reportUnavailable('Grok ' + account.id, error); await assertOwner(); return { id: account.id, name: 'Grok account', kind: 'local', available: false,
        models: [], native_voice: false, credentialInfo: { email: null, location: path.join(account.home, 'auth.json') },
        dispatch: async () => { throw Error('Original Grok account unavailable'); } }; }
    }, stop.signal);
    discovery.accounts.set(account.id, { home: account.home, stop, unmount });
  }
}

/** Says once per distinct reason why an account reads as unavailable; the fallback otherwise hides it. */
const reportedUnavailable = new Set<string>();
function reportUnavailable(label: string, error: unknown) {
  const reason = `${label}: ${error instanceof Error ? error.message : String(error)}`.slice(0, 300);
  if (reportedUnavailable.has(reason) || reportedUnavailable.size > 64) return;
  reportedUnavailable.add(reason);
  console.error('[ComputerUseModels] Account unavailable', reason);
}

type ImportedCodexAccount = { home: string; id: string; name: string; accountId: string; email?: string };
let current: { ownerId: string; sessionId: string; signature: string; lifetime: AbortController; nativeAccountKey?: string; privateHomeRequired?: boolean } | undefined;

// Return only a fixed diagnostic for the current local account. The native
// refresh guard owns the decision. Never forward provider messages or paths.
export function localCodexRefreshWarning() {
  if (current?.privateHomeRequired && !current.lifetime.signal.aborted)
    return 'Local Codex refresh requires an owner-only account directory (mode 0700). Confirm account ownership before changing permissions.';
}

// A routing hint only. The broker still validates the fresh account and catalog.
export function matchesOriginalCodexAccount(ownerId: string, sessionId: string, id: string) {
  return !!current?.nativeAccountKey && !current.lifetime.signal.aborted &&
    current.ownerId === ownerId && current.sessionId === sessionId && id === 'account:' + current.nativeAccountKey;
}
async function localModelRegistration(storage: FileStorageManager, ownerId: string) {
  const imported = await readImportedCodexAccounts(storage, ownerId);
  const antigravityCommand = process.platform === 'win32'
    ? path.join(os.homedir(), '.local', 'bin', 'agy.exe')
    : path.join(os.homedir(), '.local', 'bin', 'agy');
  const antigravityExecutable = fs.lstatSync(antigravityCommand, { throwIfNoEntry: false });
  const hasAntigravity = !(process as NodeJS.Process & { mas?: boolean }).mas &&
    antigravityExecutable?.isFile() === true &&
    (process.getuid === undefined || antigravityExecutable.uid === process.getuid());
  const signature = JSON.stringify([imported, hasAntigravity]);
  return { imported, hasAntigravity, signature, antigravityCommand };
}

// Reuse registration only. Dispatch still resolves the current account, model,
// entitlement and quota and reads the credential through the normal broker.
export async function hasCurrentCodexRegistration(storage: FileStorageManager): Promise<boolean> {
  const mounted = current;
  if (!mounted || mounted.lifetime.signal.aborted) return false;
  const { currentModelOwner } = await import('../api/src/services/provider/user-model-connections');
  const owner = await currentModelOwner(storage);
  if (mounted.ownerId !== owner.ownerId || mounted.sessionId !== owner.sessionId) return false;
  const registration = await storage.get<{ userId: string }>('computer-use', 'registration-owner');
  if (registration && registration.userId !== owner.ownerId) throw Error('Original Computer Use owner required');
  const { signature } = await localModelRegistration(storage, owner.ownerId);
  return current === mounted && !mounted.lifetime.signal.aborted && mounted.signature === signature;
}

export async function prepareComputerUseModelConnections(storage: FileStorageManager) {
  const { currentModelOwner, registerCodexPoolReads } = await import('../api/src/services/provider/user-model-connections');
  const owner = await currentModelOwner(storage);
  const registration = await storage.get<{ userId: string }>('computer-use', 'registration-owner');
  if (registration && registration.userId !== owner.ownerId) throw Error('Original Computer Use owner required');
  await prepareComputerUseGrokConnections(storage, owner);
  await Promise.all([
    prepareComputerUseClaudeHomeConnection(storage, owner)
      .catch(error => console.warn('[ComputerUseModels] Claude Code unavailable:', error instanceof Error ? error.message : error)),
    import('./computer-use-oauth-accounts').then(module => module.prepareComputerUseOAuthConnections(storage))
      .catch(error => console.warn('[ComputerUseOAuth] Accounts unavailable:', error instanceof Error ? error.message : error)),
  ]);
  const { imported, hasAntigravity, signature, antigravityCommand } = await localModelRegistration(storage, owner.ownerId);
  if (current?.ownerId === owner.ownerId && current.sessionId === owner.sessionId && current.signature === signature) return;
  current?.lifetime.abort(); const lifetime = new AbortController();
  const assertOwner = async () => {
    const latest = await currentModelOwner(storage);
    const registered = await storage.get<{ userId: string }>('computer-use', 'registration-owner');
    if (lifetime.signal.aborted || latest.ownerId !== owner.ownerId || latest.sessionId !== owner.sessionId || registered && registered.userId !== owner.ownerId)
      throw Error('Model account changed');
  };
  if (hasAntigravity) mountLocalModelConnection(owner.ownerId, 'local:antigravity',
    antigravityConnection({ command: antigravityCommand, assertOwner, lifetime: lifetime.signal }),
    lifetime.signal);
  const recordRead = registerCodexPoolReads(storage, owner, lifetime.signal);
  mountLocalModelConnection(owner.ownerId,'local:codex',async(codexModel)=> {
    try {
      const connection = await localCodexModelConnection(owner.ownerId, assertOwner, undefined, lifetime.signal, codexModel);
      recordRead('local:codex');
      if (current?.lifetime === lifetime) {
        current.nativeAccountKey = connection?.account_key;
        current.privateHomeRequired = false;
      }
      if (connection) return connection;
    }
    catch (error) {
      recordRead('local:codex', error);
      reportUnavailable('Codex local:codex', error);
      await assertOwner();
      if (current?.lifetime === lifetime)
        current.privateHomeRequired = (error as NodeJS.ErrnoException | null)?.code === 'CODEX_HOME_NOT_PRIVATE';
    }
    return {credentialInfo:await codexCredentialInfo(PathManager.getProviderHomes().codex.configDir,assertOwner),id:'local:codex',name:'Local Codex account',kind:'local',available:false,models:[],dispatch:async()=>{throw Error('Local Codex account unavailable')}};
  },lifetime.signal);
  for (const account of imported) {
    mountLocalModelConnection(owner.ownerId,account.id,async(codexModel)=>{
      try {
        const connection = await localCodexModelConnection(owner.ownerId, assertOwner, account, lifetime.signal, codexModel);
        recordRead(account.id);
        if (connection) return connection;
      }
      catch (error) { recordRead(account.id, error); reportUnavailable('Codex '+account.id, error); await assertOwner(); }
      return {credentialInfo:await codexCredentialInfo(account.home,assertOwner),id:account.id,name:account.name,kind:'local',available:false,models:[],dispatch:async()=>{throw Error('Codex account unavailable')}};
    },lifetime.signal);
  }
  current={ownerId:owner.ownerId,sessionId:owner.sessionId,signature,lifetime};
}

async function readImportedCodexAccounts(storage: FileStorageManager, ownerId: string): Promise<ImportedCodexAccount[]> {
  const value=await storage.get<ImportedCodexAccount[]>('native-model-accounts','codex:'+ownerId);
  if(value===undefined||value===null)return [];
  if(!Array.isArray(value)||value.length>31||new Set(value.map(row=>row.id)).size!==value.length||value.some(row=>
    !row||!['accountId,home,id,name','accountId,email,home,id,name'].includes(Object.keys(row).sort().join(','))||
    row.email!==undefined&&(typeof row.email!=='string'||row.email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email))||!/^local:codex:[a-f0-9]{24}$/.test(row.id)||
    typeof row.home!=='string'||!path.isAbsolute(row.home)||typeof row.name!=='string'||!row.name.trim()||row.name.length>100||
    /[\x00-\x1f\x7f]/.test(row.name)||typeof row.accountId!=='string'||!row.accountId||row.accountId.length>256||row.id!=='local:codex:'+createHash('sha256').update(row.accountId).digest('hex').slice(0,24)))throw Error('Invalid connected Codex accounts');
  return value;
}

/** Explicit native owner action. Retains the selected private CLI home as the
 * refresh owner; passive discovery never scans or imports account directories. */
export async function importComputerUseCodexAccount(storage: FileStorageManager, home: string, name: string) {
  if(typeof home!=='string'||!path.isAbsolute(home)||home.length>4096||/[\x00-\x1f\x7f]/.test(home)||
    typeof name!=='string'||!name.trim()||name.length>100||/[\x00-\x1f\x7f]/.test(name))throw Error('Choose a private Codex home and account name');
  const {currentModelOwner}=await import('../api/src/services/provider/user-model-connections');
  const owner=await currentModelOwner(storage),canonical=fs.realpathSync(home);
  const assertOwner=async()=>{const latest=await currentModelOwner(storage);const registration=await storage.get<{userId:string}>('computer-use','registration-owner');
    if(latest.ownerId!==owner.ownerId||latest.sessionId!==owner.sessionId||registration&&registration.userId!==owner.ownerId)throw Error('Model account owner changed');};
  await assertOwner();
  const bytes: Buffer = await require('./computer-use-account-file.cjs').readComputerUseAccountCredential(canonical);
  let accountId: string;
  let email: string | null;
  try {
    const tokens = parseCustomerCodexSessionCredential(bytes);
    accountId = tokens.account_id;
    email = codexSessionEmail(tokens);
    if (!email) throw Error('Codex account identity unavailable');
  } finally { bytes.fill(0); }
  const id='local:codex:'+createHash('sha256').update(accountId).digest('hex').slice(0,24);
  const accounts=await readImportedCodexAccounts(storage,owner.ownerId);
  const next=[...accounts.filter(row=>row.id!==id),{id,home:canonical,name:name.trim(),accountId,email}];
  if(next.length>31)throw Error('A maximum of 31 additional Codex accounts is supported');
  await assertOwner();await storage.put('native-model-accounts','codex:'+owner.ownerId,next);await assertOwner();
  await prepareComputerUseModelConnections(storage);
  return {connection_id:id,name:name.trim(),provider:'codex'};
}
