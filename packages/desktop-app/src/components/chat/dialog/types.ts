import type {
  AgentExamplePhrase,
  Provider,
  ProviderModelSettings,
  SessionConversation,
  ToolId,
} from '@aglit-ai/types';
import type { ApiAgent } from '../../../types/api';

export const ROOT_AGENT_ID = 'root-agent';

export type StreamPreferences = {
  browser: boolean;
  app: boolean;
  desktop: boolean;
  terminal: boolean;
};

type ChatDialogApiConfig = {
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
   * Return a truthy string to override the default `/chats/:sessionId?agentId=...` endpoint.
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
   * Build the REST path for stopping a running chat session.
   */
  buildStopChatPath?: (sessionId: string, agentId: string) => string | null | undefined;
};

export type ChatDialogProps = {
  isOpen: boolean;
  onClose: () => void;
  agentId: string;
  initialMessage?: string;
  autoLaunch?: boolean;
  onAutoLaunchComplete?: () => void;
  initialSession?: SessionConversation | null;
  messagePlaceholder?: string;
  allowSessionActions?: boolean;
  inlineModeOverride?: boolean;
  streamPreferencesOverride?: Partial<StreamPreferences>;
  agentConfigOverride?: ApiAgent | null;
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
  sessionApiConfig?: ChatDialogApiConfig;
  forkSessionId?: string | null;
  showInlineLiveStreamDock?: boolean;
  sessionContext?: string | null;
  examplePhraseTagFilter?: string | string[] | null;
  providerArgs?: string[];
  containerClassName?: string;
  onSessionIdChange?: (sessionId: string | null) => void;
  /**
   * Callback fired after a chat is successfully deleted.
   * Use this to handle navigation (e.g., close webview on mobile, redirect on web).
   */
  onChatDeleted?: () => void;
};

export type ChatAgentSummary = {
  id: string;
  name?: string;
  shortDescription?: string;
  description?: string;
  picture?: string | null;
  examplePhrases?: AgentExamplePhrase[];
  version?: number | null;
  toolIds?: ToolId[];
  /** Security config with profile IDs for browser, terminal, and desktop app */
  securityConfig?: {
    browserProfileId?: string;
    terminalProfileId?: string;
    desktopAppProfileId?: string;
  };
  /** Provider settings (chat/vision provider and model) */
  providerSettings?: ProviderModelSettings;
};
