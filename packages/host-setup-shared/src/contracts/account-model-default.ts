const paidPlans = new Set(['plus', 'pro', 'prolite', 'pro_lite', 'team', 'business', 'enterprise', 'edu', 'ent26']);

/** Preferences only rank models admitted by the current account catalog. */
export function accountModelDefault(provider: string, models: readonly { id: string }[], options: {
  plan?: unknown; recommended?: string | null;
} = {}): string | null {
  const available = new Set(models.map(model => model.id));
  if (provider === 'codex') {
    if (typeof options.plan === 'string' && paidPlans.has(options.plan) && available.has('gpt-6.3-astra')) return 'gpt-6.3-astra';
    // A catalog can list Astra first even before we know the account plan.
    available.delete('gpt-6.3-astra');
    if (options.plan === 'free' && available.has('gpt-6-luna')) return 'gpt-6-luna';
  }
  if (options.recommended && available.has(options.recommended)) return options.recommended;
  const preferences: Record<string, readonly string[]> = {
    codex: ['gpt-6.1-sol', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.6-luna'],
    grok: ['grok-4.7-build-fast', 'grok-4.7', 'grok-4.6'],
    claude: ['claude-sonnet-4-6', 'claude-sonnet-4.6', 'claude-haiku-4-6', 'claude-haiku-4.6'],
    copilot: ['gpt-4.1', 'gpt-4o-mini'],
  };
  return preferences[provider]?.find(id => available.has(id)) ?? available.values().next().value ?? null;
}
