export type SessionProvider = 'claude' | 'codex';

/**
 * Normalize various provider identifiers that might appear in persisted session metadata
 * or responses from older backends into the canonical session provider values.
 */
export function normalizeSessionProvider(value?: string | null): SessionProvider {
  const normalized = (value || '').toLowerCase();

  if (
    normalized === 'codex' ||
    normalized === 'openai' ||
    normalized.includes('chatgpt') ||
    normalized.includes('gpt')
  ) {
    return 'codex';
  }

  if (normalized === 'claude' || normalized === 'anthropic' || normalized.startsWith('claude-')) {
    return 'claude';
  }

  return 'claude';
}
