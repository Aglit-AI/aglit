/** Routing preference only. Account authority is always supplied by the platform. */
function resolveModelProxyPreference({ session, agent, provider }) {
  return typeof session === 'boolean' ? session : typeof agent === 'boolean' ? agent : provider === 'aglit';
}

/** One model selection for desktop, web and mobile. Provider names select an
 * account, never a different agent loop. Legacy Aglit is input migration only. */
function resolveModelExecutionSelection({ provider, model, catalog, useModelProxy }) {
  const automatic = model == null || ['', 'default', 'auto', 'smart-auto'].includes(model);
  const requested = automatic ? '' : String(model).trim();
  const legacy = provider === 'aglit';
  const actualProvider = legacy
    ? catalog.models.find(entry => entry.id === (requested || catalog.defaultModel))?.provider ?? catalog.models[0]?.provider
    : provider;
  const eligible = catalog.models.filter(entry => entry.provider === actualProvider);
  const selected = requested || (eligible.some(entry => entry.id === catalog.defaultModel) ? catalog.defaultModel : eligible[0]?.id);
  if (!actualProvider || !selected || !eligible.some(entry => entry.id === selected)) {
    throw new Error('Selected model is unavailable for the connected provider');
  }
  return { harnessProvider: 'codex', provider: actualProvider, model: selected,
    useModelProxy: typeof useModelProxy === 'boolean' ? useModelProxy : legacy };
}

function selectCodexAccountModel(options) {
  const selected = resolveModelExecutionSelection(options);
  return { provider: selected.harnessProvider, model: selected.model };
}
module.exports = { resolveModelProxyPreference, resolveModelExecutionSelection, selectCodexAccountModel };
