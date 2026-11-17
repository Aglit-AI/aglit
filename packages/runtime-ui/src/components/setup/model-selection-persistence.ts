import type { Provider } from '@aglit-ai/types';
import { agentSettingsAction } from '../settings/agent-settings-action';
import { modelProxyAction } from './model-proxy-action';

/** Confirm an interrupted save without replaying it or querying other accounts. */
export async function saveModelSelection(employeeId: string, selection: {
  provider: Provider; model: string; useModelProxy?: boolean; connectionId?: string | null;
}, deviceId?: string) {
  let writeFailure: unknown;
  try {
    const result = await modelProxyAction({model_action:'select',employee_id:employeeId,
      provider:selection.provider,model_id:selection.model,
      ...(selection.useModelProxy === undefined ? {} : {use_model_proxy:selection.useModelProxy}),
      ...(selection.connectionId === undefined ? {} : {connection_id:selection.connectionId})},deviceId);
    if (!result.success) throw new Error('Couldn’t save model settings.');
    // Current runtimes reread the exact resolved account and transport before acknowledging.
    if (result.saved_selection?.provider === selection.provider && result.saved_selection.model === selection.model)
      return;
  } catch (failure) { writeFailure = failure; }
  const {agent} = await agentSettingsAction('overview',employeeId,undefined,deviceId);
  const settings = agent.providerSettings;
  if (settings?.chatProvider !== selection.provider || settings.chatModel !== selection.model ||
      selection.useModelProxy !== undefined && (settings.useModelProxy === true) !== selection.useModelProxy ||
      selection.connectionId !== undefined && (settings.chatEndpointId || null) !== (selection.connectionId || null)) {
    throw writeFailure ?? new Error('Model settings could not be confirmed. Reopen settings to check the saved selection.');
  }
}
