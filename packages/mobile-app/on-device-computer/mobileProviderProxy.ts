import { NativeModules, Platform } from 'react-native';
import type { MobileOAuthProvider } from '../../host-setup-shared/src/contracts/mobile-agent-setup';
import { parseMobileProviderAccounts } from '../../host-setup-shared/src/contracts/mobile-agent-setup';
import { pumpMobilePoolResponses, type MobilePoolSelection, type MobilePoolNativeModule } from './mobilePoolResponseBridge';
import type { MobileSharedCodexModels } from './mobileSharedCodexModels';

type ProxyModule = {
  available: boolean;
  start(namespace: string, provider: Exclude<MobileOAuthProvider, 'codex'>): Promise<void>;
  models(): Promise<Array<{ id: string; name: string }>>;
  accounts?(): Promise<unknown>;
  selectAccount?(id: string): Promise<void>;
  authorize(): Promise<void>;
  reauthorize?(): Promise<void>;
  stop(): Promise<void>;
};
const native: (ProxyModule & Partial<MobilePoolNativeModule>) | undefined = Platform.OS === 'ios' || Platform.OS === 'android' ? NativeModules.MobileProviderProxyModule : undefined;
let binding: { key: string; opening: Promise<void> } | null = null;
let activePump: Promise<unknown> | null = null;
let lifecycle = Promise.resolve();
function queueLifecycle(run: () => Promise<void>) {
  const next = lifecycle.then(run);
  lifecycle = next.catch(() => {});
  return next;
}
export const mobileProxyAvailable = Boolean(native?.available);
export const mobilePoolAvailable = Boolean(native?.poolAvailable && native.startPool && native.takePool && native.sendPool);
export async function stopMobileProviderProxy() {
  binding = null;
  if (native?.available) await queueLifecycle(() => native.stop());
}
export function prepareMobileProviderProxy(namespace: string, provider: MobileOAuthProvider, poolId?: string) {
  const key = JSON.stringify([namespace, provider, poolId ?? null]);
  if (binding?.key === key) return binding.opening;
  if (poolId && (provider !== 'codex' || !mobilePoolAvailable || !/^[a-f0-9]{64}$/.test(namespace)))
    return Promise.reject(new Error('Model Account Pool requires a supported native build and signed-in account'));
  if (provider !== 'codex' && (!native?.available || !/^[a-f0-9]{64}$/.test(namespace))) return Promise.reject(new Error('This OAuth provider requires a native build and an owned account'));
  const opening = queueLifecycle(async () => {
    if (poolId) {
      await native!.stop();
      await native!.startPool!(namespace);
    } else if (provider === 'codex') {
      if (native?.available) await native.stop();
    } else await native!.start(namespace, provider);
  });
  const current = binding = { key, opening };
  void opening.catch(() => { if (binding === current) binding = null; });
  return opening;
}
export async function withMobilePoolResponses<Result>(namespace: string, models: MobileSharedCodexModels,
  selection: MobilePoolSelection, signal: AbortSignal, run: (signal: AbortSignal) => Promise<Result>) {
  if (!mobilePoolAvailable || signal.aborted || activePump) throw new Error('Model Account Pool is unavailable or busy');
  const request = new AbortController();
  const stop = () => request.abort();
  signal.addEventListener('abort', stop, { once: true });
  let failure: string | undefined;
  const pump = activePump = pumpMobilePoolResponses(native as MobilePoolNativeModule, namespace, models, selection, request.signal,
    reason => { failure = reason; })
    .then(() => { if (!request.signal.aborted) throw new Error('Model Account Pool stopped'); });
  try {
    return await Promise.race([run(request.signal), pump.then(() => { throw new Error('Model Account Pool stopped'); })]);
  } catch (error) {
    if (failure && !signal.aborted) throw new Error(failure);
    throw error;
  } finally {
    request.abort();
    signal.removeEventListener('abort', stop);
    await pump.catch(() => {});
    if (activePump === pump) activePump = null;
  }
}
export async function mobileProxyModels() {
  if (!native?.available) throw new Error('Native OAuth providers are unavailable');
  const models = await native.models();
  if (!Array.isArray(models) || models.length > 512 || models.some(model => !model ||
      Object.keys(model).sort().join(',') !== 'id,name' || typeof model.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model.id) ||
      typeof model.name !== 'string' || !model.name || model.name.length > 200) || new Set(models.map(model => model.id)).size !== models.length) {
    throw new Error('The connected account catalog is invalid');
  }
  return models;
}
export async function mobileProxyAccounts() {
  if (!native?.accounts) return [];
  return parseMobileProviderAccounts(await native.accounts());
}
export async function selectMobileProxyAccount(id: string) {
  if (!native?.selectAccount) throw new Error('Update the mobile app to select a saved account.');
  await native.selectAccount(id);
}
export async function authorizeMobileProxy(signal: AbortSignal, forceLogin = false) {
  if (!native?.available) throw new Error('Native OAuth providers are unavailable');
  if (signal.aborted) throw new Error('Sign-in cancelled');
  let switching = forceLogin;
  if (switching && !native.reauthorize) {
    if ((await mobileProxyModels()).length > 0) throw new Error('Update the mobile app to switch provider accounts.');
    switching = false;
  }
  const abort = () => { void stopMobileProviderProxy().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try { await (switching ? native.reauthorize!() : native.authorize()); if (signal.aborted) throw new Error('Sign-in cancelled'); }
  catch (error) { binding = null; throw error; }
  finally { signal.removeEventListener('abort', abort); }
}
