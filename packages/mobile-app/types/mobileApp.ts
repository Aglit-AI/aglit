import type { components } from '@aglit-ai/types';
import type { ChatModeParam, SessionConversation } from '@aglit-ai/types';

export type HomeScopeKind = 'all' | 'team' | 'organization' | 'company';

export type HomeScopeOption = {
  value: string;
  label: string;
  kind: HomeScopeKind;
  scopeId?: string;
};

export type ManagedScopeSource = {
  slug?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
};

export type AuthPayload = {
  accessToken?: string | null;
  accessTokenExpiresAt?: number | string | null;
  refreshToken?: string | null;
  csrfToken?: string | null;
  sessionId?: string | null;
  authMethod?: string | null;
  user?: { email?: string | null };
  userEmail?: string | null;
};

export type AgentSummary = components['schemas']['RemoteAgentSummary'] & {};

export type TaskSummary = components['schemas']['Task'];

export type MobileChatLandingFeedTaskItem = {
  id: string;
  title: string;
  description?: string;
  imageUrl?: string;
  isPersonalized?: boolean;
};

export type MobileChatLandingFeedResponse = {
  success?: boolean;
  taskItems?: MobileChatLandingFeedTaskItem[];
};

export type HomeTrackedReference = {
  id: string;
  slug: string;
  displayName?: string;
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  primaryAssistantEmployeeId?: string;
  primaryAssistantName?: string;
  primaryAssistantShortDescription?: string;
  primaryAssistantExamplePhrases?: string[];
  websiteBranding?: MobileWebsiteBranding;
};

export type MobileWebsiteBranding = {
  capturedAt?: string;
  sourcePageUrl?: string;
  brandColors?: {
    primary?: string;
    secondary?: string;
    accent?: string;
    textOnPrimary?: string;
  };
  background?: {
    path?: string;
    sourceUrl?: string;
  };
  fonts?: Array<{
    family?: string;
    weight?: string;
    style?: string;
    path?: string;
    sourceUrl?: string;
  }>;
};

export type CompanyRoleRecord = {
  scopeType?: 'company' | 'organization' | 'team';
  scopeId?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  role?: string;
};

export type ChatLandingAglitOption = {
  id: string;
  label: string;
  primaryLabel?: string;
  scopeLabel?: string;
  kind: 'default' | 'reference';
  scopeType?: 'company' | 'organization' | 'team';
  companyId?: string;
  organizationId?: string;
  teamId?: string;
  companyName?: string;
  organizationName?: string;
  teamName?: string;
  companyLogoUrl?: string;
  primaryAssistantEmployeeId: string;
  primaryAssistantName: string;
  primaryAssistantShortDescription: string;
  primaryAssistantExamplePhrases?: string[];
  websiteBranding?: MobileWebsiteBranding;
};

export type MobileManagedSource = {
  slug?: string;
  companyId?: string;
  organizationId?: string;
  teamId?: string;
};

export type MobileHomeReferencesResponse = {
  success?: boolean;
  references?: HomeTrackedReference[];
};

export type ConversationSummary = components['schemas']['RemoteConversationSummary'] & {
  preview?: string | null;
  agentName: string;
  lastActivity: string;
  toolExecutionCount?: number;
  hasErrors?: boolean;
  recentPreviewFramePath?: string;
  previewFramePath?: string;
  status?: 'active' | 'paused' | 'completed';
  sessionContext?: {
    recentPreviewFramePath?: string;
    recentPreviewFirstMessage?: string;
    recentPreviewLatestMessage?: string;
    recentPreviewLatestKind?: string;
    recentPreviewLatestIsReasoning?: boolean;
    remoteAuth?: {
      userEmail?: string;
    };
    [key: string]: unknown;
  };
};

export type MobileChatLaunchIntent = 'attachments' | 'voice_record';

export type PipelineNavigationTarget = { pipelineId: string; runId: string; attemptId: string };

export type TaskNavigationTarget = {
  taskId: string;
  action?: 'cancel_task' | 'reassign_task' | 'complete_task';
};

export type ActiveChatTarget = {
  pipeline?: PipelineNavigationTarget;
  /** Opens the Tasks page focused on this task instead of a chat. */
  task?: TaskNavigationTarget;
  employeeId: string;
  title: string;
  deviceId: string;
  sessionId?: string;
  context?: string | null;
  examplePhraseFilter?: string | string[] | null;
  mode?: ChatModeParam | null;
  audit?: boolean;
  loginToken?: string | null;
  initialSessionSnapshot?: SessionConversation | null;
  approvalResourceId?: string;
  pendingLaunchMessage?: string | null;
  pendingSessionReply?: {
    id: string;
    responseKey?: string | null;
    message: string;
  } | null;
  launchIntent?: MobileChatLaunchIntent | null;
  openLoadingImmediately?: boolean;
  surface?: 'chat' | 'computer' | 'terminal';
  pairedChatTarget?: ActiveChatTarget | null;
  platform?: 'mac' | 'win' | 'linux' | null;
  urlPath?: string | null;
  reloadNonce?: string | null;
};

export type RecentConversationPreviewParts = {
  firstMessage: string | null;
  latestMessage: string | null;
  latestIsReasoning: boolean;
  fallbackText: string | null;
};
