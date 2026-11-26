import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mountLocalModelConnection } from '@aglit-ai/runtime-api/node/providers/local-model-connections';
import { createLiteLLMAccountTransport, type LiteLLMAccountBinding } from '@aglit-ai/runtime-api/node/providers/litellm-account-transport';
import type { LocalModelConnection } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import type { FileStorageManager } from '../api/src/services/core/file-storage-manager';
import { PathManager } from '../api/src/utils/path-manager';
import { getVenvPythonPath } from '../api/src/utils/python-env';
import { ensureModelPythonRuntime } from '../api/src/utils/model-python-runtime';

/**
 * The Claude login in this computer user's own Claude home, offered as `local:claude`.
 *
 * It is found by home, the way `local:codex` and Grok accounts are, so every Aglit
 * profile on the computer (Dev, Staging, Production) sees the same signed-in account.
 * The login is read in place and never written: Claude's own app stays the one owner
 * that signs in and renews it, so profiles cannot race on a renewal, and nothing is
 * copied, moved or imported. Managed and guest identities resolve their own runtime
 * home (see discoverProviderHomes) and never inherit the physical user's login.
 */
const CONNECTION_ID = 'local:claude';
const ACCOUNT_ID = 'original-claude';
const LOGIN_FILE = '.credentials.json';
const NAME = 'Local Claude account';
const MODELS_TTL_MS = 10 * 60_000;

type Login = { accessToken: string; expiresAt?: number };

async function readLogin(home: string): Promise<Login> {
  const bytes: Buffer = await require('./computer-use-account-file.cjs').readComputerUseAccountCredential(home, LOGIN_FILE);
  try {
    const login = JSON.parse(bytes.toString('utf8'))?.claudeAiOauth;
    const accessToken = login?.accessToken;
    if (typeof accessToken !== 'string' || !accessToken || accessToken.length > 65536 || /[\x00-\x20\x7f]/.test(accessToken))
      throw Error('No Claude login in the Claude home');
    if (Array.isArray(login.scopes) && !login.scopes.includes('user:inference')) throw Error('The Claude login does not allow model use');
    const expiresAt = typeof login.expiresAt === 'number' && Number.isFinite(login.expiresAt) ? login.expiresAt : undefined;
    if ((expiresAt ?? Infinity) <= Date.now() + 60_000) throw Error('The Claude login expired; open Claude on this computer to renew it');
    return { accessToken, expiresAt };
  } finally { bytes.fill(0); }
}

const catalogs = new Map<string, { models: string[]; until: number }>();
const catalogReads = new Map<string, Promise<string[]>>();
/** The models Claude itself lists for this login. A failed read keeps the last list for the same login. */
async function accountModels(accessToken: string): Promise<string[]> {
  const key = createHash('sha256').update(accessToken).digest('hex');
  const cached = catalogs.get(key);
  if (cached && cached.until > Date.now()) return cached.models;
  let pending = catalogReads.get(key);
  if (!pending) {
    pending = (async () => {
      const response = await fetch('https://api.anthropic.com/v1/models?limit=1000', {
        headers: { authorization: `Bearer ${accessToken}`, 'anthropic-version': '2023-06-01', 'anthropic-beta': 'oauth-2025-04-20' },
        redirect: 'error', signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw Error(`Claude did not list models for this login (HTTP ${response.status})`);
      const data = (await response.json() as { data?: unknown })?.data;
      const models = [...new Set((Array.isArray(data) ? data : []).map(model => (model as { id?: unknown })?.id)
        .filter((id): id is string => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(id)))].slice(0, 512);
      if (catalogs.size >= 8) catalogs.delete(catalogs.keys().next().value!);
      catalogs.set(key, { models, until: Date.now() + MODELS_TTL_MS });
      return models;
    })().catch(error => { if (cached) return cached.models; throw error; })
      .finally(() => { catalogReads.delete(key); });
    catalogReads.set(key, pending);
  }
  return pending;
}

const reported = new Set<string>();
function reportUnavailable(error: unknown) {
  const reason = (error instanceof Error ? error.message : String(error)).slice(0, 300);
  if (reported.has(reason) || reported.size > 16) return;
  reported.add(reason);
  console.error('[ComputerUseModels] Account unavailable', `Claude ${CONNECTION_ID}: ${reason}`);
}

let mounted: { ownerId: string; sessionId: string; lifetime: AbortController } | undefined;

/** Mounts `local:claude` while the Claude home holds a login file; unmounts it when the file is gone. */
export async function prepareComputerUseClaudeHomeConnection(storage: FileStorageManager, owner: { ownerId: string; sessionId: string }) {
  const present = fs.existsSync(path.join(PathManager.getProviderHomes().claude.configDir, LOGIN_FILE));
  if (mounted && (!present || mounted.ownerId !== owner.ownerId || mounted.sessionId !== owner.sessionId)) {
    mounted.lifetime.abort();
    mounted = undefined;
  }
  if (!present || mounted) return;
  const { currentModelOwner } = await import('../api/src/services/provider/user-model-connections');
  const lifetime = new AbortController();
  const live = async () => {
    lifetime.signal.throwIfAborted();
    const current = await currentModelOwner(storage);
    if (current.ownerId !== owner.ownerId || current.sessionId !== owner.sessionId) throw Error('Original Claude account owner changed');
    lifetime.signal.throwIfAborted();
  };
  await live();
  const readBinding = async (): Promise<LiteLLMAccountBinding & { expiresAt?: number }> => {
    await live();
    const login = await readLogin(PathManager.getProviderHomes().claude.configDir);
    const models = await accountModels(login.accessToken);
    await live();
    return { ownerId: owner.ownerId, accountId: ACCOUNT_ID, provider: 'anthropic', baseUrl: 'https://api.anthropic.com',
      apiKey: login.accessToken, expiresAt: login.expiresAt, models: models.map(id => ({ id, gatewayModel: id })) };
  };
  const transport = createLiteLLMAccountTransport({ ownerId: owner.ownerId, accountId: ACCOUNT_ID, provider: 'anthropic',
    python: getVenvPythonPath('litellm'), prepare: ensureModelPythonRuntime, signal: lifetime.signal, assertOwner: live, readBinding });
  mountLocalModelConnection(owner.ownerId, CONNECTION_ID, async (): Promise<LocalModelConnection> => {
    const location = path.join(PathManager.getProviderHomes().claude.configDir, LOGIN_FILE);
    const credentialInfo = { email: null, location };
    try {
      const binding = await readBinding();
      const models = binding.models.map(model => ({ id: model.id, name: model.id, provider: 'claude' as const }));
      return { id: CONNECTION_ID, name: NAME, kind: 'local', available: models.length > 0, expiresAt: binding.expiresAt,
        models, native_voice: false, credentialInfo,
        async readCredential(model) {
          const current = await readBinding();
          if (!current.models.some(value => value.id === model)) throw Error('Claude model unavailable');
          return current;
        },
        async dispatch(request, signal) {
          await live();
          if (!models.some(value => value.id === request.model)) throw Error('Claude model unavailable');
          return transport.dispatch(Buffer.from(JSON.stringify(request)), signal);
        } };
    } catch (error) {
      reportUnavailable(error);
      await live();
      return { id: CONNECTION_ID, name: NAME, kind: 'local', available: false, models: [], native_voice: false, credentialInfo,
        dispatch: async () => { throw Error('Local Claude account unavailable'); } };
    }
  }, lifetime.signal);
  mounted = { ...owner, lifetime };
}
