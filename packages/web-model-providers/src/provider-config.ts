import type { ProviderConfig } from './types';

export const PROVIDER_CONFIGS: Record<string, ProviderConfig> = {
  chatgpt: {
    id: 'chatgpt',
    label: 'ChatGPT',
    toolId: 'custom_web_chatgpt',
    sendAction: 'ask',
    supportsInlineResponse: false,
    responseSelectors: [
      '[data-message-author-role="assistant"]',
      'article[data-testid^="conversation-turn"] [data-message-author-role="assistant"]',
      'article[data-testid^="conversation-turn"] .markdown',
      'main .markdown',
    ],
    loadingSelectors: [
      'button[aria-label*="Stop" i]',
      'button[data-testid="stop-button"]',
      '[data-loading="true"]',
    ],
  },
  claude: {
    id: 'claude',
    label: 'Claude',
    toolId: 'custom_web_claude',
    sendAction: 'ask',
    supportsInlineResponse: false,
    responseSelectors: [
      '[data-message-author-role="assistant"]',
      'div[data-testid="message"] [data-message-author-role="assistant"]',
      'div[data-testid="message"] .markdown',
      'main .markdown',
    ],
    loadingSelectors: [
      'button[aria-label*="Stop" i]',
      'button[data-testid="stop-button"]',
      '[data-loading="true"]',
    ],
  },
  gemini: {
    id: 'gemini',
    label: 'Gemini',
    toolId: 'custom_web_gemini',
    sendAction: 'send_chat',
    supportsInlineResponse: true,
    responseSelectors: [
      'model-response',
      '[data-message-author-role="assistant"]',
      '.response-content',
      '.message-content',
    ],
    loadingSelectors: ['.loading', '[data-loading="true"]', '.animate-pulse'],
  },
  grok: {
    id: 'grok',
    label: 'Grok',
    toolId: 'custom_web_grok',
    sendAction: 'ask',
    supportsInlineResponse: false,
    responseSelectors: [
      '.response-content-markdown',
      '.message-bubble',
      '[data-message-author-role="assistant"]',
      'div.message-content',
      'article [data-message-author-role="assistant"]',
    ],
    loadingSelectors: [
      'button[aria-label*="Stop" i]',
      'button[data-testid="stop-button"]',
      '[data-loading="true"]',
    ],
  },
};

const PROVIDER_ALIASES: Record<string, string> = {
  openai: 'chatgpt',
  codex: 'chatgpt',
  chat: 'chatgpt',
};

export const resolveProviderConfig = (
  providerId: string | undefined,
  override?: string
): ProviderConfig => {
  const normalized = (override || providerId || 'chatgpt').toLowerCase();
  const resolved = PROVIDER_ALIASES[normalized] ?? normalized;
  if (PROVIDER_CONFIGS[resolved]) return PROVIDER_CONFIGS[resolved];

  const fallbackKey = Object.keys(PROVIDER_CONFIGS).find(key => normalized.includes(key));
  return (fallbackKey && PROVIDER_CONFIGS[fallbackKey]) || PROVIDER_CONFIGS.chatgpt;
};
