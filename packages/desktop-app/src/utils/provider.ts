export type CanonicalProvider = 'claude' | 'codex';

export function normalizeProviderInput(value?: string | null): CanonicalProvider | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'claude' || lower === 'anthropic') {
    return 'claude';
  }
  if (lower === 'codex' || lower === 'openai') {
    return 'codex';
  }
  return null;
}

export function providerToLegacy(
  value?: string | null
): 'anthropic' | 'openai' | null {
  const normalized = normalizeProviderInput(value);
  if (!normalized) {
    return null;
  }
  return normalized === 'codex' ? 'openai' : 'anthropic';
}

export function providerDisplayLabel(provider: CanonicalProvider | null | undefined): string {
  if (!provider) {
    return 'Unknown';
  }
  return provider === 'codex' ? 'OpenAI' : 'Claude';
}

export function normalizeSessionProvider(value?: string | null): CanonicalProvider {
  return normalizeProviderInput(value) ?? 'claude';
}
