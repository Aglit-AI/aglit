function normalizeCodexReasoningEffort(raw) {
  const value = (raw ?? '').trim().toLowerCase();
  return ['low', 'medium', 'high', 'xhigh'].includes(value) ? value : 'medium';
}

function resolveCodexDefaultSettings(env) {
  return {
    reasoningEffort: normalizeCodexReasoningEffort(env?.AGLIT_CODEX_REASONING_EFFORT),
    serviceTier: 'default',
  };
}

module.exports = { normalizeCodexReasoningEffort, resolveCodexDefaultSettings };
