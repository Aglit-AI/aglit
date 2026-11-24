import type { RuntimeApi } from '@aglit-ai/types';
import { modelProxyAction } from '../setup/model-proxy-action';
import {
  MOBILE_PROVIDER_SIGN_IN_TIMEOUT_MS,
  mobileOAuthProviders,
  type MobileAgentSetupAdapter,
  type MobileAgentSetupState,
  type MobileOAuthProvider,
} from '../../../../host-setup-shared/src/contracts/mobile-agent-setup';

type ModelCatalog = RuntimeApi.GetAgentModelCatalogOutput;

/** Providers whose CLI sign-in the device can open for the person to finish there. */
export const DEVICE_SIGN_IN_PROVIDERS: readonly MobileOAuthProvider[] = ['codex', 'claude', 'grok'];
const SIGN_IN_POLL_MS = 3000;

const providerAccounts = (catalog: ModelCatalog, provider: MobileOAuthProvider) =>
  (catalog.accounts ?? []).filter(account => account.kind === 'local' && !account.id.startsWith('local:custom:') &&
    (account.source_connection_id ?? account.id) !== 'local:aglit-account-pool' &&
    !(account.source_connection_id ?? account.id).startsWith('local:team-pool:') &&
    account.models.some(model => model.provider === provider));

const accountIdentities = (catalog: ModelCatalog, provider: MobileOAuthProvider) =>
  new Set(providerAccounts(catalog, provider).filter(account => account.available)
    .map(account => JSON.stringify([account.id, account.account_key ?? ''])));

function stateFor(catalog: ModelCatalog, provider: MobileOAuthProvider): MobileAgentSetupState {
  const supported = DEVICE_SIGN_IN_PROVIDERS.includes(provider);
  const seen = new Set<string>();
  const models = providerAccounts(catalog, provider).filter(account => account.available)
    .flatMap(account => account.models.filter(model => model.provider === provider))
    .filter(model => model.id && model.id.length <= 128 && !seen.has(model.id) && Boolean(seen.add(model.id)))
    .map(model => ({ id: model.id, name: (model.name || model.id).slice(0, 256) }));
  const connected = supported && models.length > 0;
  const savedModel = catalog.settings.provider === provider ? catalog.settings.model : null;
  return {
    phase: 'provider',
    account: {
      provider,
      status: !supported ? 'unavailable' : connected ? 'connected' : 'sign-in-required',
      models: connected ? models : [],
      defaultModel: connected ? (models.some(model => model.id === savedModel) ? savedModel : models[0]?.id ?? null) : null,
      ...(!supported ? { issue: 'provider-not-supported' as const } : {}),
    },
    capabilities: mobileOAuthProviders.map(value => ({ provider: value, supported: DEVICE_SIGN_IN_PROVIDERS.includes(value) })),
    draft: { employeeName: '', model: null, systemPrompt: '' },
  };
}

/**
 * Drives the shared provider account page against a desktop computer, local or remote.
 * Sign-in opens on that computer through its model tool; this page waits until the
 * computer reports the new account. Credentials never pass through this page.
 */
export function createDeviceProviderSetupAdapter(employeeId: string, deviceId?: string): MobileAgentSetupAdapter {
  let generation = 0;
  const readLocal = async () => {
    const { catalog_result: catalog } = await modelProxyAction({ model_action: 'catalog', employee_id: employeeId, local_only: true }, deviceId);
    if (!catalog?.success) throw new Error('Couldn’t read accounts on that computer.');
    return catalog;
  };
  return {
    version: 1,
    kind: 'mobile',
    async getState(input) {
      const catalog = await readLocal();
      const saved = mobileOAuthProviders.find(provider => provider === catalog.settings.provider);
      return stateFor(catalog, input?.provider ?? saved ?? 'codex');
    },
    async connectProvider({ provider }) {
      if (!DEVICE_SIGN_IN_PROVIDERS.includes(provider)) throw new Error('This provider can’t sign in on that computer yet.');
      const started = generation;
      const before = accountIdentities(await readLocal(), provider);
      if (generation !== started) throw new Error('Sign-in was closed before it started.');
      await modelProxyAction({ model_action: 'provider_login', provider, mode: 'login' } as Parameters<typeof modelProxyAction>[0], deviceId, employeeId);
      if (generation !== started) throw new Error('Sign-in was closed before it finished.');
      const deadline = Date.now() + MOBILE_PROVIDER_SIGN_IN_TIMEOUT_MS;
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, SIGN_IN_POLL_MS));
        if (generation !== started) throw new Error('Sign-in was closed before it finished.');
        const current = await readLocal().catch(() => null);
        if (generation !== started) throw new Error('Sign-in was closed before it finished.');
        if (current && [...accountIdentities(current, provider)].some(identity => !before.has(identity))) return;
      }
      throw new Error('A newly available account was not confirmed. Finish signing in on that computer, then refresh accounts; signing in again to the same account may keep its identity unchanged.');
    },
    async saveConfiguration() { throw new Error('Not available for this computer.'); },
    async resetProviderSelection() { generation += 1; },
    async cancel() { generation += 1; },
  };
}
