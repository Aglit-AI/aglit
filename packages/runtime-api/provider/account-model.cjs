/** Routing preference only. Account authority is always supplied by the platform. */
function resolveModelProxyPreference({ session, agent }) {
  return typeof session === 'boolean' ? session : typeof agent === 'boolean' ? agent : false;
}

/** One model selection for desktop, web and mobile. Provider names select an
 * account, never a different agent loop. */
function resolveModelExecutionSelection({ provider, model, catalog, useModelProxy }) {
  const automatic = model == null || ['', 'default', 'auto', 'smart-auto'].includes(model);
  const requested = automatic ? '' : String(model).trim();
  const googleModel = /^gemini-/i.test(requested);
  const actualProvider = googleModel ? 'gemini' : provider;
  const eligible = catalog.models.filter(entry => entry.provider === actualProvider);
  const selected = requested || (eligible.some(entry => entry.id === catalog.defaultModel) ? catalog.defaultModel : eligible[0]?.id);
  if (!actualProvider || !selected || !eligible.some(entry => entry.id === selected)) {
    throw new Error('Selected model is unavailable for the connected provider');
  }
  // Google models stay on the Antigravity account even when a saved chat still
  // labels them as another provider. Every other account label still selects a
  // model for the Codex harness.
  return { harnessProvider: actualProvider === 'gemini' ? 'gemini' : 'codex', provider: actualProvider, model: selected,
    useModelProxy: actualProvider === 'gemini' ? false : useModelProxy === true };
}

function selectCodexAccountModel(options) {
  const selected = resolveModelExecutionSelection(options);
  if (selected.harnessProvider !== 'codex') throw new Error('Selected model is unavailable for the Codex harness');
  return { provider: selected.harnessProvider, model: selected.model };
}
module.exports = { resolveModelProxyPreference, resolveModelExecutionSelection, selectCodexAccountModel };
