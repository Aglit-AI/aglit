import type { P1AgentExamplePhrase as AgentExamplePhrase } from './generated/tool-schemas';

export type ExamplePhraseWithTags = AgentExamplePhrase & { tags?: string[] };
type MaybeExamplePhrase = ExamplePhraseWithTags | string | null | undefined;

export const normalizeExamplePhrase = (input: MaybeExamplePhrase): ExamplePhraseWithTags | null => {
  if (input == null) {
    return null;
  }

  if (typeof input === 'string') {
    const phrase = input.trim();
    if (!phrase) {
      return null;
    }
    return { phrase };
  }

  const phrase = (input.phrase || '').trim();
  if (!phrase) {
    return null;
  }

  return { phrase };
};

export const normalizeExamplePhraseList = (
  phrases?: MaybeExamplePhrase[] | null
): ExamplePhraseWithTags[] => {
  if (!Array.isArray(phrases)) {
    return [];
  }

  const byPhrase = new Map<string, ExamplePhraseWithTags>();
  phrases.forEach(entry => {
    const normalized = normalizeExamplePhrase(entry);
    if (!normalized) {
      return;
    }
    const key = normalized.phrase.toLowerCase();
    if (!byPhrase.has(key)) {
      byPhrase.set(key, normalized);
    }
  });

  return Array.from(byPhrase.values());
};

export const examplePhrasesToStrings = (
  phrases: ReadonlyArray<ExamplePhraseWithTags | string | null | undefined>
): string[] =>
  phrases
    .map(example => {
      if (typeof example === 'string') {
        return example.trim();
      }
      if (example && typeof example === 'object' && typeof example.phrase === 'string') {
        return example.phrase.trim();
      }
      return '';
    })
    .filter((phrase, index, array) => phrase && array.indexOf(phrase) === index);

// The first loaded configuration is authoritative, including an explicit empty list.
export const collectConfiguredExamplePhraseStrings = (...sources: unknown[]): string[] => {
  for (const source of sources) {
    if (Array.isArray(source)) {
      return examplePhrasesToStrings(normalizeExamplePhraseList(source));
    }
  }
  return [];
};

// Shared onboarding suggestions for agent configurations without usable examples.
export const DEFAULT_AGENT_EXAMPLE_PHRASES: AgentExamplePhrase[] = [
  { phrase: 'How do I use Aglit?' },
  { phrase: 'What can you help me with?' },
  { phrase: 'Open the browser and search the web for me.' },
];

export const withDefaultAgentExamplePhrases = <T extends { examplePhrases?: AgentExamplePhrase[] }>(
  config: T
): T => normalizeExamplePhraseList(config.examplePhrases).length > 0
  ? config
  : { ...config, examplePhrases: DEFAULT_AGENT_EXAMPLE_PHRASES.map(example => ({ ...example })) };
