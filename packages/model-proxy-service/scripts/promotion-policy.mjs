// Resolve intent independently of observed health so stale candidates fail closed.
export function expectedDisableFastPriority(value) {
  const normalized = String(value ?? '0')
    .trim()
    .toLowerCase();
  if (['1', 'true', 'yes'].includes(normalized)) return true;
  if (['0', 'false', 'no'].includes(normalized)) return false;
  throw new Error('Fast-priority disable policy must be an explicit boolean.');
}

export function promotionSmokeBody(model = 'gpt-6.1-sol', effort = 'medium') {
  if (!model.trim() || !['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(effort)) {
    throw new Error('Promotion smoke requires a model and supported reasoning effort.');
  }
  return {
    model,
    reasoning: { effort },
    instructions: 'Reply exactly OK.',
    input: [
      { role: 'user', content: [{ type: 'input_text', text: 'Connectivity check. Reply OK.' }] },
    ],
    stream: true,
    store: false,
  };
}
