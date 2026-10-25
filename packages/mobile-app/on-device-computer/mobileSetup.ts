import type { MobileAgentSetupAdapter } from '../../host-setup-shared/src/contracts/mobile-agent-setup';
import { parseMobileAgentSetupConfiguration, parseMobileAgentSetupProviderConnection } from '../../host-setup-shared/src/contracts/mobile-agent-setup';
import { RUNTIME_API_ROUTE_DEFS } from '@aglit-ai/types/generated/runtime-api-types';
import type { OnDeviceComputer } from './runtime';
import { validateNativeInput } from './schemaValidation';

/** Every method closes over the native-selected computer. No renderer selectors. */
export function createMobileAgentSetup(computer: OnDeviceComputer, options: {
  editing(): boolean; saved(name: string): Promise<void>; cancelled(): void;
}) {
  let alive = true, operation: AbortController | null = null;
  const current = () => { if (!alive) throw new Error('Computer setup closed'); };
  const adapter: MobileAgentSetupAdapter = {
    version: 1, kind: 'mobile',
    async getState() {
      current();
      const connected = computer.supportsChatGPT && await computer.providerStatus();
      const models = connected ? await computer.providerModels() : [];
      current();
      const state = computer.state();
      const model = models.some(item => item.id === state.model) ? state.model : models.find(item => item.id === 'gpt-6-luna')?.id ?? models[0]?.id ?? null;
      return { phase: connected ? state.configured && !options.editing() ? 'ready' : 'name' : 'provider',
        account: { provider: 'codex', status: !computer.supportsChatGPT ? 'unavailable' : connected ? 'connected' : 'sign-in-required', models, defaultModel: model },
        draft: { employeeName: state.assistant_name, model, systemPrompt: state.system_prompt ?? '' } };
    },
    async connectProvider(input) {
      parseMobileAgentSetupProviderConnection(input); current();
      if (operation) throw new Error('A provider operation is already running');
      const controller = operation = new AbortController();
      try { await computer.connectChatGPT('gpt-6-luna', controller.signal, () => {}); current(); }
      finally { if (operation === controller) operation = null; }
    },
    async saveConfiguration(input) {
      const value = parseMobileAgentSetupConfiguration(input); current();
      const configuration = { name: value.employeeName, assistant_name: value.employeeName, model: value.model, system_prompt: value.systemPrompt };
      validateNativeInput(RUNTIME_API_ROUTE_DEFS.configureOnDeviceComputer.requestBodySchema!, configuration);
      if (operation) throw new Error('A provider operation is already running');
      if (!await computer.providerStatus() || !(await computer.providerModels()).some(model => model.id === value.model)) throw new Error('Connect ChatGPT and choose an available model');
      current();
      const controller = operation = new AbortController();
      try {
        await computer.connectChatGPT(value.model, controller.signal, () => {}); current();
        await computer.client.execute('configureOnDeviceComputer', configuration); current();
        await options.saved(value.employeeName);
      } finally { if (operation === controller) operation = null; }
    },
    async cancel() { current(); operation?.abort(); options.cancelled(); },
  };
  return { adapter, dispose() { alive = false; operation?.abort(); operation = null; } };
}
