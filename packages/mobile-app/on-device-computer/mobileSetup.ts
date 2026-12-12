import type { MobileAgentSetupAdapter, MobileOAuthProvider } from '../../host-setup-shared/src/contracts/mobile-agent-setup';
import { mobileOAuthProviders, parseMobileAgentSetupConfiguration, parseMobileAgentSetupProviderConnection, parseMobileAgentSetupStateInput, parseMobileProviderAccountSelection } from '../../host-setup-shared/src/contracts/mobile-agent-setup';
import { accountModelDefault } from '../../host-setup-shared/src/contracts/account-model-default';
import { RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types/generated/runtime-api-types';
import type { OnDeviceComputer } from './runtime';
import { isMobileTeamPoolId } from './mobileModelSelection';
import { validateNativeInput } from './schemaValidation';

/** Every method closes over the native-selected computer. No renderer account/computer selectors. */
export function createMobileAgentSetup(computer: OnDeviceComputer, options: {
  editing(): boolean; saved(name: string): Promise<void>; cancelled(): void;
}) {
  let alive = true, abandoned = false, operation: AbortController | null = null;
  let selected: MobileOAuthProvider = computer.configuredProvider;
  const current = () => { if (!alive) throw new Error('Computer setup closed'); };
  const choose = (provider: MobileOAuthProvider, localAccounts = options.editing() && computer.state().configured) => { computer.selectProvider(provider, localAccounts); selected = provider; };
  const chooseLocal = (provider: MobileOAuthProvider) => choose(provider, computer.state().configured);
  const reset = () => { selected = computer.configuredProvider; computer.selectProvider(selected, false, true); };
  const finish = (controller: AbortController) => {
    if (operation !== controller) return;
    operation = null;
    if (!alive || abandoned) reset();
  };
  const adapter: MobileAgentSetupAdapter = {
    version: 1, kind: 'mobile',
    async getState(input) {
      const request = parseMobileAgentSetupStateInput(input); current();
      if (request) {
        if (operation) throw new Error('A provider operation is already running');
        chooseLocal(request.provider);
      }
      const provider = selected;
      const supported = computer.providerSupported(provider);
      const accounts = supported ? await computer.providerAccounts() : [];
      let connected = false;
      let models: Awaited<ReturnType<OnDeviceComputer['providerModels']>> = [];
      if (supported) {
        try {
          connected = await computer.providerStatus();
          if (connected) models = await computer.providerModels();
        } catch (error) {
          const pools = accounts.filter(account => isMobileTeamPoolId(account.id));
          if (!pools.length || pools.some(pool => pool.selected)) throw error;
          connected = false;
        }
      }
      current();
      if (provider !== selected) throw new Error('Provider selection changed');
      const plan = selected === 'codex' && models.some(item => item.id === 'gpt-6.3-astra')
        ? await computer.localCodexPlan() : undefined;
      current();
      if (provider !== selected) throw new Error('Provider selection changed');
      const state = computer.state();
      const model = models.some(item => item.id === state.model) ? state.model
        : accountModelDefault(selected, models, { plan, recommended: selected === 'codex' ? 'gpt-6-luna' : null });
      return { phase: connected ? state.configured && selected === computer.configuredProvider && models.some(item => item.id === state.model) && !options.editing() ? 'ready' : 'name' : 'provider',
        capabilities: mobileOAuthProviders.map(provider => ({ provider, supported: computer.providerSupported(provider) })),
        accounts,
        account: { provider: selected, status: !supported ? 'unavailable' : connected ? 'connected' : 'sign-in-required', accountId: accounts.find(account => account.selected)?.id, models, defaultModel: model },
        draft: { employeeName: state.assistant_name, provider: selected, model, systemPrompt: state.system_prompt ?? '' } };
    },
    async connectProvider(input) {
      const value = parseMobileAgentSetupProviderConnection(input); current();
      if (operation) throw new Error('A provider operation is already running');
      abandoned = false; chooseLocal(value.provider);
      const controller = operation = new AbortController();
      try { await computer.connectChatGPT('', controller.signal, () => {}, true); current(); }
      finally { finish(controller); }
    },
    async selectAccount(input) {
      const value = parseMobileProviderAccountSelection(input); current();
      if (operation) throw new Error('A provider operation is already running');
      abandoned = false; chooseLocal(value.provider);
      const controller = operation = new AbortController();
      try { await computer.selectProviderAccount(value.accountId); current(); }
      finally { finish(controller); }
    },
    async saveConfiguration(input) {
      const value = parseMobileAgentSetupConfiguration(input); current();
      if (operation) throw new Error('A provider operation is already running');
      const configuration = { provider: value.provider, name: value.employeeName, assistant_name: value.employeeName, model: value.model, system_prompt: value.systemPrompt };
      validateNativeInput(RUNTIME_API_ROUTE_DEFS.configureOnDeviceComputer.requestBodySchema!, configuration);
      abandoned = false;
      const controller = operation = new AbortController();
      try {
        choose(value.provider);
        const connected = await computer.providerStatus().catch(() => {
          throw new Error('SETUP_MOBILE_ACCOUNT_CHECK_FAILED');
        });
        if (!connected) throw new Error('SETUP_PROVIDER_SIGN_IN_INCOMPLETE');
        const models = await computer.providerModels().catch(() => {
          throw new Error('SETUP_MOBILE_ACCOUNT_CHECK_FAILED');
        });
        if (!models.some(model => model.id === value.model)) throw new Error('SETUP_MOBILE_MODEL_UNAVAILABLE');
        current();
        if (controller.signal.aborted) throw new Error('Computer setup closed');
        // Saving local settings requires an admitted model, not a synthetic
        // inference turn. The first actual chat runs through the normal checks.
        await computer.client.execute('configureOnDeviceComputer', configuration).catch(() => {
          throw new Error('SETUP_MOBILE_SAVE_FAILED');
        });
        current();
        await options.saved(value.employeeName).catch(() => {
          throw new Error('SETUP_MOBILE_OPEN_FAILED');
        });
      } finally { finish(controller); }
    },
    async resetProviderSelection() { current(); abandoned = true; operation?.abort(); if (!operation) reset(); },
    async cancel() { current(); abandoned = true; operation?.abort(); if (!operation) reset(); options.cancelled(); },
  };
  return { adapter, dispose() { alive = false; abandoned = true; operation?.abort(); if (!operation) { try { reset(); } catch { /* Preserve an in-flight native provider read. */ } } } };
}
