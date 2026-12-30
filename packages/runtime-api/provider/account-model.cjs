/** Routing preference only. Account authority is always supplied by the platform. */
function resolveModelProxyPreference({ session, agent }) {
  return typeof session === 'boolean' ? session : typeof agent === 'boolean' ? agent : false;
}

/** Match the requested provider and any explicit model against the account catalog. */
function resolveModelExecutionSelection({ provider, model, catalog, useModelProxy }) {
  const automatic = model == null || ['', 'default', 'auto', 'smart-auto'].includes(model);
  const requested = automatic ? '' : String(model).trim();
  const eligible = catalog.models.filter(entry => entry.provider === provider);
  const preferred = provider === 'codex' && eligible.some(entry => entry.id === 'gpt-6.3-astra')
    ? 'gpt-6.3-astra' : undefined;
  const selected = requested || preferred || (eligible.some(entry => entry.id === catalog.defaultModel) ? catalog.defaultModel : eligible[0]?.id);
  if (!provider || !selected || !eligible.some(entry => entry.id === selected)) {
    throw new Error('Selected model is unavailable for the connected provider');
  }
  return { harnessProvider: provider === 'gemini' ? 'gemini' : 'codex', provider, model: selected,
    useModelProxy: provider === 'gemini' ? false : useModelProxy === true };
}

function selectCodexAccountModel(options) {
  const selected = resolveModelExecutionSelection(options);
  if (selected.harnessProvider !== 'codex') throw new Error('Selected model is unavailable for the Codex harness');
  return { provider: selected.harnessProvider, model: selected.model };
}
module.exports = { resolveModelProxyPreference, resolveModelExecutionSelection, selectCodexAccountModel };
