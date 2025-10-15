import type { AgentConfig, AgentExamplePhrase, SessionConversation } from '@aglit-ai/types';

export type Provider = 'claude' | 'codex';

export type StreamPreferences = {
  browser: boolean;
  desktop: boolean;
  terminal: boolean;
};

export type SessionDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  agentId: string;
  provider: Provider;
  initialMessage?: string;
  autoLaunch?: boolean;
  onAutoLaunchComplete?: () => void;
  initialSession?: SessionConversation | null;
  shouldPrefillInitialMessage?: boolean;
  messagePlaceholder?: string;
  allowSessionActions?: boolean;
  inlineModeOverride?: boolean;
  streamPreferencesOverride?: Partial<StreamPreferences>;
  agentConfigOverride?: AgentConfig | null;
  hideToolEvents?: boolean;
  useOverlayChrome?: boolean;
  renderInline?: boolean;
  allowAgentNavigation?: boolean;
  headerVariant?: 'default' | 'publicChat';
};

export type SessionAgentSummary = {
  id: string;
  name?: string;
  shortDescription?: string;
  description?: string;
  picture?: string | null;
  examplePhrases?: AgentExamplePhrase[];
  version?: number | null;
};
