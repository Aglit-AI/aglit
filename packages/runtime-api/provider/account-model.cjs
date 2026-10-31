/** The caller supplies a freshly admitted catalog; IDs and model names grant no access. */
function selectCodexAccountModel({ provider, model, catalog }) {
  const eligible = catalog.models.filter(entry => provider === 'codex' || entry.provider === provider);
  const requested = typeof model === 'string' ? model.trim() : '';
  const selected = requested ||
    (eligible.some(entry => entry.id === catalog.defaultModel) ? catalog.defaultModel : eligible[0]?.id);
  if (!selected || !eligible.some(entry => entry.id === selected)) {
    throw new Error('Selected model is unavailable for the connected account');
  }
  return { provider: 'codex', model: selected };
}
module.exports = { selectCodexAccountModel };
