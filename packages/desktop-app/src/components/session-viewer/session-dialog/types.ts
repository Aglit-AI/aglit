import type {
  AgentConfig,
  AgentExamplePhrase,
  SessionConversation,
  Provider,
} from '@aglit-ai/types';

export const ROOT_AGENT_ID = 'root-agent';

export type StreamPreferences = {
  browser: boolean;
  app: boolean;
  desktop: boolean;
  terminal: boolean;
};

export type SessionDialogApiConfig = {
  /**
   * Build the REST path for creating a new session.
   * Return a truthy string to override the default `/agents/:agentId/sessions/init` endpoint.
   */
  buildInitSessionPath?: (
    agentId: string | null | undefined,
    provider: Provider
  ) => string | null | undefined;
  /**
   * Build the REST path for fetching an existing session.
   * Return a truthy string to override the default `/sessions/:sessionId?agentId=...` endpoint.
   */
  buildGetSessionPath?: (sessionId: string, agentId: string | null) => string | null | undefined;
  /**
   * Build the REST path for approving a pending tool execution.
   */
  buildApproveToolPath?: (toolExecutionId: string, agentId: string) => string | null | undefined;
  /**
   * Build the REST path for rejecting a pending tool execution.
   */
  buildRejectToolPath?: (toolExecutionId: string, agentId: string) => string | null | undefined;
  /**
   * Build the REST path for cancelling a stream.
   */
  buildCancelStreamPath?: (streamId: string, agentId: string) => string | null | undefined;
  /**
   * Build the REST path for cancelling an active session/process.
   */
  buildCancelSessionPath?: (sessionId: string, agentId: string) => string | null | undefined;
};

export type SessionDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  agentId: string;
  provider: Provider;
  defaultModel?: string | null;
  initialMessage?: string;
  autoLaunch?: boolean;
  onAutoLaunchComplete?: () => void;
  initialSession?: SessionConversation | null;
  messagePlaceholder?: string;
  allowSessionActions?: boolean;
  inlineModeOverride?: boolean;
  streamPreferencesOverride?: Partial<StreamPreferences>;
  agentConfigOverride?: AgentConfig | null;
  hideToolEvents?: boolean;
  useOverlayChrome?: boolean;
  /**
   * Applies chrome styling (border, background, shadow) around the chat container.
   * Disable for full-page remote chat surfaces where the dialog shell is redundant.
   */
  useCardChrome?: boolean;
  /** Hide the standard session header (agent avatar + metadata). */
  hideHeader?: boolean;
  layout?: 'desktop' | 'public';
  allowAgentNavigation?: boolean;
  headerVariant?: 'default' | 'publicChat';
  onBack?: (() => void) | null;
  sessionApiConfig?: SessionDialogApiConfig;
  forkSessionId?: string | null;
  showInlineLiveStreamDock?: boolean;
  sessionContext?: string | null;
  examplePhraseTagFilter?: string | string[] | null;
  providerArgs?: string[];
  containerClassName?: string;
  onSessionIdChange?: (sessionId: string | null) => void;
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
