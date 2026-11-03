import { mountLocalModelConnection } from '@aglit-ai/runtime-api/node/providers/local-model-connections';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { LocalModelConnection } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import { createLiteLLMAccountTransport } from '@aglit-ai/runtime-api/node/providers/litellm-account-transport';
import { createModelAccountPool } from '@aglit-ai/runtime-api/node/providers/model-account-pool';
import { readCodexAccountModels } from '../../model-proxy-service/src/codex-account-models';
import { getVenvPythonPath } from '../api/src/utils/python-env';
import { PathManager } from '../api/src/utils/path-manager';

const catalogs = new Map<string,{models:{id:string;name:string}[];until:number}>();
const catalogReads = new Map<string,Promise<{id:string;name:string}[]>>();

/** Original user's existing CLI home only. No account import, home scan, login or
 * credential copy. Access is supplied by the native owner composition. */
export async function localCodexModelConnection(ownerId: string, assertOwner: () => Promise<unknown>): Promise<LocalModelConnection | null> {
  await assertOwner();
  const home = PathManager.getProviderHomes().codex.configDir;
  const file = path.join(home, 'auth.json');
  if (!fs.existsSync(file)) return null;
  const readCredential = () => {
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const stat = fs.fstatSync(fd), parent = fs.lstatSync(home);
      if (!stat.isFile() || stat.size > 1048576 || stat.uid !== process.getuid?.() || stat.mode & 0o077 ||
          !parent.isDirectory() || parent.isSymbolicLink() || parent.uid !== process.getuid?.() || parent.mode & 0o022)
        throw Error('Original account credential unavailable');
      return fs.readFileSync(fd);
    } finally { fs.closeSync(fd); }
  };
  const credential = readCredential();
  let models: { id: string; name: string }[];
  try {
    const key=ownerId+':'+createHash('sha256').update(credential).digest('hex');
    const cached=catalogs.get(key);
    if(cached&&cached.until>Date.now())models=cached.models;
    else {
      let pending=catalogReads.get(key);
      if(!pending){const bytes=Buffer.from(credential);pending=readCodexAccountModels(bytes,AbortSignal.timeout(15000),assertOwner)
        .then(view=>{if(catalogs.size>=32)catalogs.delete(catalogs.keys().next().value!);catalogs.set(key,{models:view.models,until:Date.now()+60000});return view.models})
        .finally(()=>{bytes.fill(0);catalogReads.delete(key)});catalogReads.set(key,pending);}
      models=await pending;
    }
  }
  finally { credential.fill(0); }
  await assertOwner();
  const lifetime = new AbortController();
  const accountId = 'original-codex';
  const readBinding = async () => {
    await assertOwner(); const credential = readCredential();
    try {
      const auth = JSON.parse(credential.toString('utf8')), tokens = auth?.tokens;
      if (auth.OPENAI_API_KEY || typeof tokens?.access_token !== 'string' || !tokens.access_token ||
          typeof tokens.account_id !== 'string' || !tokens.account_id) throw Error('ChatGPT account required');
      return { ownerId, accountId, provider: 'codex', baseUrl: 'https://chatgpt.com/backend-api/codex',
        apiKey: tokens.access_token, upstreamAccountId: tokens.account_id,
        models: models.map(value => ({ id: value.id, gatewayModel: value.id })) };
    } finally { credential.fill(0); }
  };
  const readAccount = async () => {
      const binding = await readBinding();
      let expiresAt: number | undefined;
      try { const claims = JSON.parse(Buffer.from(binding.apiKey.split('.')[1], 'base64url').toString('utf8'));
        if (typeof claims.exp === 'number' && Number.isFinite(claims.exp)) expiresAt = claims.exp * 1000;
      } catch { /* Claims only determine skipping, never admission. */ }
      return { ownerId, id: accountId, revision: createHash('sha256').update(binding.apiKey).digest('hex'),
        available: models.length > 0, expiresAt, models: models.map(value => value.id) };
  };
  const pool = createModelAccountPool({ ownerId, poolId: 'local:codex', signal: lifetime.signal, assertOwner,
    readAccounts: async () => [await readAccount()],
    transport: () => createLiteLLMAccountTransport({ ownerId, accountId, provider: 'codex',
      python: getVenvPythonPath('litellm'), signal: lifetime.signal, assertOwner, readBinding }),
  });
  const account = await readAccount();
  return { id: 'local:codex', name: 'Local Codex account', kind: 'local', available: models.length > 0 && account.available && (account.expiresAt ?? Infinity) > Date.now(),
    accountRevision: account.revision, expiresAt: account.expiresAt,
    models: models.map(value => ({ ...value, provider: 'codex' })),
    async readCredential(model) {
      await assertOwner(); const binding = await readBinding(); const account = await readAccount();
      if (!binding.models.some(value => value.id === model) || (account.expiresAt ?? Infinity) <= Date.now()) throw Error('Current Codex credential unavailable');
      return { ...binding, expiresAt: account.expiresAt };
    },
    async dispatch(request, signal) {
      await assertOwner();
      if (!models.some(value => value.id === request.model) || signal.aborted) throw Error('Model unavailable for this account');
      if (!fs.existsSync(getVenvPythonPath('litellm'))) throw Error('Install the local model runtime to run inference on this computer');
      return pool.dispatch(Buffer.from(JSON.stringify(request)), signal);
    } };
}

let current: { ownerId: string; sessionId: string; lifetime: AbortController } | undefined;
export async function prepareComputerUseModelConnections(storage: FileStorageManager) {
  const { currentModelOwner } = await import('../api/src/services/provider/user-model-connections');
  const owner = await currentModelOwner(storage);
  const registration = await storage.get<{ userId: string }>('computer-use', 'registration-owner');
  if (registration && registration.userId !== owner.ownerId) throw Error('Original Computer Use owner required');
  if (current?.ownerId === owner.ownerId && current.sessionId === owner.sessionId) return;
  current?.lifetime.abort(); const lifetime = new AbortController();
  const assertOwner = async () => {
    const latest = await currentModelOwner(storage);
    const registered = await storage.get<{ userId: string }>('computer-use', 'registration-owner');
    if (lifetime.signal.aborted || latest.ownerId !== owner.ownerId || latest.sessionId !== owner.sessionId || registered && registered.userId !== owner.ownerId)
      throw Error('Model account changed');
  };
  mountLocalModelConnection(owner.ownerId,'local:codex',async()=> {
    try { const connection = await localCodexModelConnection(owner.ownerId,assertOwner); if(connection)return connection; }
    catch { await assertOwner(); }
    return {id:'local:codex',name:'Local Codex account',kind:'local',available:false,models:[],dispatch:async()=>{throw Error('Local Codex account unavailable')}};
  },lifetime.signal);
  current={ownerId:owner.ownerId,sessionId:owner.sessionId,lifetime};
}
