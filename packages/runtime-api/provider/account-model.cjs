/** Routing preference only. Account authority is always supplied by the platform. */
function resolveModelProxyPreference({ session, agent }) {
  return typeof session === 'boolean' ? session : typeof agent === 'boolean' ? agent : false;
}

/** One model selection for desktop, web and mobile. Provider names select an
 * account, never a different agent loop. */
function resolveModelExecutionSelection({ provider, model, catalog, useModelProxy }) {
  const automatic = model == null || ['', 'default', 'auto', 'smart-auto'].includes(model);
  const requested = automatic ? '' : String(model).trim();
  const actualProvider = provider;
  const eligible = catalog.models.filter(entry => entry.provider === actualProvider);
  const selected = requested || (eligible.some(entry => entry.id === catalog.defaultModel) ? catalog.defaultModel : eligible[0]?.id);
  if (!actualProvider || !selected || !eligible.some(entry => entry.id === selected)) {
    throw new Error('Selected model is unavailable for the connected provider');
  }
  return { harnessProvider: 'codex', provider: actualProvider, model: selected,
    useModelProxy: useModelProxy === true };
}

function selectCodexAccountModel(options) {
  const selected = resolveModelExecutionSelection(options);
  return { provider: selected.harnessProvider, model: selected.model };
}
module.exports = { resolveModelProxyPreference, resolveModelExecutionSelection, selectCodexAccountModel };
