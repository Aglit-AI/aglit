/**
 * System Tools Provider
 * Provides core system functionality for agent operations
 */

import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import {
  AppMemoryUpdate,
  CallToolResult,
  ComputerMetricsToolResult,
  EntityMemory,
  ExtendedJSONSchema,
  GlobalMemoryOperation,
  type HomePersonalizationTheme,
  type LiveStream,
  type LiveStreamSubtitleTrack,
  P1ChatInput,
  P1TodoInput,
  RespondToUserAttachmentInput,
  SessionBugReport,
  SessionMessageAttachment,
  type Task,
  type VisualFrame,
  WebsiteMemoryUpdate,
  WELL_KNOWN_APP_IDS,
  getToolSchema,
  sanitizeBugReports,
} from '@aglit-ai/types';
import { container, delay, inject, singleton } from 'tsyringe';

import {
  buildSessionAssetUri,
  isAnySessionAssetUri,
  stripAnySessionAssetScheme,
} from '../../../../config/app-scheme';
import {
  AGLIT_DEEP_LINK_SCHEME,
  buildSystemDeepLink,
  isSystemDeepLinkPatternId,
  listSystemDeepLinkPatterns,
  type SystemDeepLinkBuildResult,
} from '../../../../utils/system-deep-link-registry';
import { PathManager } from '../../../../utils/path-manager';
import {
  buildDeferredToolExecutionRecoveryHint,
  findDeferredToolExecutionHints,
} from '../../deferred-tool-execution-hints';
import {
  buildDeferredActionAudit,
  buildDeferredActionResult,
  isPendingNativeApprovalRecord,
} from '../../deferred-tool-result-contract';
import {
  cropProofImage,
  isEffectivelyBlackProofImage,
  normalizeProofBoundingBox,
  type NormalizedProofBoundingBox,
} from '../../proof-image-quality';
import { resolveProofMedia } from '../../proof-media-service';
import type { AgentLearningService } from '../../../agent/agent-learning-service';
import { AgentManagementService } from '../../../agent/agent-management-service';
import { ROOT_AGENT_ID } from '../../../agent/system/root-agent';
import {
  applyAgentGlobalMemoryUpdates,
  readAgentMemories,
  writeAgentMemories,
} from '../../../agent/agent-memory-storage';
import {
  buildSystemPromptWithAssets,
  type OpenAppInfo,
} from '../../../agent/agent-system-prompt-service';
import {
  ManualActionChoice,
  PausedToolService,
  PendingApprovalEntry,
} from '../../../agent/paused-tool-service';
import {
  ChatHistoryService,
  isContinuationSessionTitle,
  readSessionConfig,
  type SessionConfigPayload,
  updateSessionAgentMode,
  updateSessionLearningState,
  updateSessionPendingLearningPayload,
  updateSessionPrewarmState,
  updateSessionTitle,
} from '../../../chat/chat-history-service';
import { writeSessionConfigFile } from '../../../chat/session-config-utils';
import {
  appendSessionTimelineEntry,
  ensureSessionTimeline,
  hasSessionTimelineEntries,
  readRecentSessionTimelineEntries,
} from '../../../chat/session-timeline-log';
import {
  ChatOrchestratorService,
  emitEventToSession,
  isDesktopAppFocused,
  releaseProviderInvocationsForSession,
  sendDesktopSessionCompletedNotification,
  setSessionAutoApproveTools,
  setSessionHiddenUntilUserMessage,
  setSessionPendingApproval,
  setSessionTitle,
  wasSessionFinalized,
  clearFinalizedFlag,
  clearClarificationFlag,
} from '../../../chat/chat-orchestrator-service';
import { PendingUserMessageService } from '../../../chat/pending-user-message-service';
import { persistSessionTerminalState } from '../../../chat/session-lifecycle-state-service';
import { ConversationSearchService } from '../../../chat/conversation-search-service';
import { SessionTodoService } from '../../../chat/session-todo-service';
import { buildHomePersonalizationScopeId } from '../../../../utils/home-personalization-scope';
import {
  DesktopService,
  stopRecordingForSessionFromRegistry,
} from '../../../core/desktop-automation-service';
import { SessionManager } from '../../../core/session-manager';
import { FileStorageManager } from '../../../core/file-storage-manager';
import { WorkspaceReviewers } from '../../../task/workspace-reviewers';
import { WindowRecordingService } from '../../../core/window/window-recording-service';
import { AgentSyncService } from '../../../default/agent-sync-service';
import {
  PersonalizationService,
  type PersonalizationBackgroundInputItem,
  type PersonalizationMusicInputItem,
} from '../../../home/personalization-service';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import { StreamStateRepository } from '../../../live-stream/stream-state-repository';
import type { DesktopAppProfileService } from '../../../profile/desktop-app-profile-service';
import { AudioRecordingService } from '../../../core/audio-recording-service';
import { ComputerMetricsService } from '../../../core/computer-metrics-service';
import * as appMemoryService from '../../../memory/app-memory-service';
import * as websiteMemoryService from '../../../memory/website-memory-service';
import { ApiKeyService } from '../../../auth/api-key-service';
import { RemoteAccessService } from '../../../remote/remote-access-service';
import type { SystemSettingsService } from '../../../system-settings-service';
import { RemoteMcpSessionService } from '../../../remote/remote-mcp-session-service';
import {
  TaskEmailRelayService,
  type EmailRelayAttachment,
} from '../../../task/task-email-relay-service';
import { TaskSlackRelayService } from '../../../task/task-slack-relay-service';
import { TaskService } from '../../../task/task-service';
import { TaskWebhookService } from '../../../task/task-webhook-service';
import {
  CompletionProofVerifier,
  formatActionableCompletionProofFollowUp,
  type CompletionProofVerdict,
} from '../../../task/completion-proof-verifier';
import { SemanticMatchingService } from '../../semantic-matching-service';
import {
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import type { ToolsProviderService } from '../../tools-provider-service';
import { filterInputSchemaByAllowedActions } from '../../../../utils/tool-action-allowlist';
import { filterSchemaActionsForOs } from '../../../../utils/tool-schema-os-filter';
import { enforceReasonRequirementOnSchema } from '../../../../utils/tool-reason-schema';
import type { DesktopWindow } from '../desktop/types';
import { BaseTool } from '../base-tool';
// Consolidated tools
// NOTE: AgentTool, McpTool, and ToolTool are registered by AgentBuilderProvider (not here)
import { CameraTool } from './tools/camera-tool';
import { ChatHistoryTool } from './tools/chat-history-tool';
import { ChatTool } from './tools/chat-tool';
import { CodeTool } from './tools/code-tool';
import { CreateApiKeyTool } from './tools/create-api-key-tool';
import { DesktopSessionTool } from './tools/desktop-session-tool';
import { ExecuteToolsTool } from './tools/execute-tools';
import { ListToolNamesTool } from './tools/list-tool-names';
import { PreviewAgentTool } from './tools/preview-agent-tool';
import { PublicChatTool } from './tools/public-chat-tool';
// AvatarTool is the internal speech engine; speak is exposed only through p1_system.
import { ApprovalsTool } from './tools/approvals-tool';
import { AvatarTool } from './tools/avatar-tool';
import { DeviceTool } from './tools/device-tool';
import { AnywhereAccessTool } from './tools/anywhere-access-tool';
import { EmitLiveStreamTool } from './tools/emit-live-stream-tool';
import { PhotosTool } from './tools/photos-tool';
import { TranscribeAudioTool } from './tools/transcribe-audio-tool';
import { PasswordsTool } from './tools/passwords-tool';
import { ProfileTool } from './tools/profile-tool';
import { TaskTool } from './tools/task-tool';
import { TodoTool } from './tools/todo-tool';
import { AglitTool } from './tools/aglit-tool';
import { requireBiometricToolApproval } from './tools/biometric-approval';
import { UpdateSystemTool } from './tools/update-system-tool';
import { ViewLiveStreamsTool } from './tools/view-live-streams-tool';
import { WaitTool } from './tools/wait-tool';
import { getAgentWorkspaceId, resolveWorkspaceScope } from './tools/workspace-scope';
// Debug tools
import { CameraCaptureService } from '../../../core/camera/camera-capture-service';
import { RemoteCameraService } from '../../../core/camera/remote-camera-service';
import { EmulateVoiceInputTool } from './tools/emulate-voice-input-tool';
import { ExecuteAppJsTool } from './tools/execute-app-js-tool';
import { ViewAppLogsTool } from './tools/view-app-logs-tool';
// Voice TTS for approval confirmations
import { voiceTTSService } from '../../../voice/voice-tts-service';
const MAX_FOLLOW_UP_SUGGESTIONS = 6;
const MAX_OPEN_APPS_SUMMARY = 5;
const RESPOND_TO_USER_RELAY_TIMEOUT_MS = 5_000;
const OPEN_APPS_OCR_HINT =
  'Hint: to read on-screen text, use `p1_desktop_view` (returns screenshotPath). If you need a specific window, first use `p1_desktop` (action=list) to get a real windowId, then screenshot it (`p1_desktop_view` with windowId or `p1_desktop` action=view). Then OCR with `p1_file` (action=image_to_text).';

const formatOpenAppsSummary = (openApps?: OpenAppInfo[] | null): string | null => {
  if (!openApps || openApps.length === 0) {
    return null;
  }

  const truncate = (value: string, maxLength = 80): string => {
    if (!value || value.length <= maxLength) {
      return value;
    }
    return `${value.slice(0, Math.max(0, maxLength - 3))}...`;
  };

  const sorted = [...openApps].sort(
    (a, b) =>
      (a.zOrderIndex ?? Number.POSITIVE_INFINITY) - (b.zOrderIndex ?? Number.POSITIVE_INFINITY)
  );
  const visibleApps = sorted.slice(0, MAX_OPEN_APPS_SUMMARY);
  const lines = visibleApps.map((app, index) => {
    const title = app.windowTitle?.trim();
    const titleSuffix = title ? ` - "${truncate(title)}"` : '';
    // Include the OS windowId explicitly so the agent can call p1_desktop view reliably.
    return `${index + 1}. ${app.appName}${titleSuffix} (Window Id ${app.windowId})`;
  });
  if (sorted.length > MAX_OPEN_APPS_SUMMARY) {
    lines.push(`...and ${sorted.length - MAX_OPEN_APPS_SUMMARY} more`);
  }
  lines.push(OPEN_APPS_OCR_HINT);
  return lines.join('\n');
};

const formatFollowUpUserMessage = (userMessage: string, openAppsSummary: string | null): string => {
  const trimmedMessage = userMessage.trim();
  const header = '### Important: This is what the user sees in this order';
  const requestHeader = "### User's Actual Request";
  if (!openAppsSummary) {
    return `${requestHeader}\n${trimmedMessage}`;
  }
  return `${header}\n${openAppsSummary}\n\n${requestHeader}\n${trimmedMessage}`;
};

const applyFollowUpMessageTemplate = (
  nextMessage: string,
  openAppsSummary: string | null,
  speakFirstPrefix: string
): string => {
  if (nextMessage.startsWith('[INSTRUCTIONS]')) {
    const marker = '[USER MESSAGE]';
    const markerIndex = nextMessage.indexOf(marker);
    if (markerIndex === -1) {
      const summaryBlock = openAppsSummary
        ? `\n\n### Important: This is what the user sees in this order\n${openAppsSummary}`
        : '';
      return `${nextMessage}${summaryBlock}`;
    }
    const head = nextMessage.slice(0, markerIndex + marker.length);
    const rawUserMessage = nextMessage.slice(markerIndex + marker.length).trim();
    const formattedUserMessage = formatFollowUpUserMessage(rawUserMessage, openAppsSummary);
    return `${head} ${formattedUserMessage}`;
  }

  const formattedUserMessage = formatFollowUpUserMessage(nextMessage, openAppsSummary);
  return `${speakFirstPrefix}[USER MESSAGE] ${formattedUserMessage}`;
};

type MemorySearchSource = 'global' | 'app' | 'website' | 'session';

interface MemorySearchResultEntry {
  source: MemorySearchSource;
  content: string;
  score: number;
  lexicalScore?: number;
  semanticScore?: number;
  entityId?: string;
  memoryId?: string;
  updatedAt?: string;
  sessionId?: string;
  title?: string;
  snippet?: string;
}

const MEMORY_SEMANTIC_ONLY_THRESHOLD = 0.45;
const MEMORY_SEARCH_STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'how',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'was',
  'what',
  'when',
  'where',
  'which',
  'with',
]);

type SpeechClipMusicAnalysisStatus = 'pending' | 'ready' | 'failed';

type SpeechClipMusicAnalysis = {
  status: SpeechClipMusicAnalysisStatus;
  audioPath: string;
  audioMtimeMs?: number;
  audioSizeBytes?: number;
  updatedAt: string;
  midiPath?: string;
  noteCount?: number;
  rawNoteCount?: number;
  elapsedMs?: number;
  error?: string;
};

/**
 * NOTE: The following tool IDs are used by the *remote MCP server only*:
 *
 *   - p1_system_copy_user_message
 *   - p1_system_copy_assistant_response
 *   - p1_system_stop_session
 *
 * They are:
 *   â€¢ NOT registered through getTools()
 *   â€¢ NOT exposed as normal agent tools
 *
 * Instead, the remote MCP HTTP router:
 *   â€¢ declares these tools in its own ListTools response
 *   â€¢ calls SystemToolsProvider.executeTool(...) directly for them
 *
 * This ensures they are ONLY available in the remote MCP integration and
 * never show up in the regular desktop/agent tool registry.
 */

@singleton()
export class SystemToolsProvider {
  name = 'System';
  requiresAuth = false;
  // System runtime tools (used by agents at runtime)
  private listToolsTool: ListToolNamesTool;
  private executeToolsTool: ExecuteToolsTool;
  // Internal speech engine for the canonical p1_system action=speak surface.
  private avatarTool: AvatarTool;
  private waitTool: WaitTool;
  private updateSystemTool: UpdateSystemTool;
  private viewLiveStreamsTool: ViewLiveStreamsTool;
  private emitLiveStreamTool: EmitLiveStreamTool;
  private cameraTool: CameraTool;
  private transcribeAudioTool: TranscribeAudioTool;
  private photosTool: PhotosTool;
  private passwordsTool: PasswordsTool;
  private profileTool: ProfileTool;
  private deviceTool: DeviceTool;
  private anywhereAccessTool: AnywhereAccessTool;

  // Consolidated tools
  // NOTE: AgentTool, McpTool, and ToolTool are registered by AgentBuilderProvider
  private chatTool: ChatTool;
  private codeTool: CodeTool;
  private chatHistoryTool: ChatHistoryTool;
  private todoTool: TodoTool;
  private approvalsTool: ApprovalsTool;
  private taskTool: TaskTool;
  private aglitTool: AglitTool;
  private publicChatTool: PublicChatTool;
  private desktopSessionTool: DesktopSessionTool;
  private createApiKeyTool: CreateApiKeyTool;
  private previewAgentTool: PreviewAgentTool;
  private readonly completionProofVerifier: CompletionProofVerifier;
  private readonly completionProofFollowUpsSent = new Set<string>();

  // Debug tools (for self-testing and debugging)
  private executeAppJsTool: ExecuteAppJsTool;
  private viewAppLogsTool: ViewAppLogsTool;
  private emulateVoiceInputTool: EmulateVoiceInputTool;

  // ToolsProviderService for list_tools
  private toolsProviderService?: ToolsProviderService;
  private readonly OPEN_APPS_CACHE_TTL_MS = 10000;
  private cachedWindows: DesktopWindow[] | null = null;
  private cachedWindowsAt = 0;
  private windowsRefreshPromise: Promise<DesktopWindow[]> | null = null;
  private memorySemanticService: SemanticMatchingService | null = null;
  private speechClipMusicAnalysisCache = new Map<string, SpeechClipMusicAnalysis>();
  private speechClipMusicAnalysisCacheLoaded = false;

  constructor(
    @inject('AgentManagementService') private agentService: AgentManagementService,
    @inject('SessionManager') private sessionManager: SessionManager,
    @inject(ChatOrchestratorService) private sessionOrchestrator: ChatOrchestratorService,
    @inject(RemoteMcpSessionService) private remoteMcpSessionService: RemoteMcpSessionService,
    @inject(StreamStateRepository) private streamStateRepository: StreamStateRepository,
    @inject(TaskService) private readonly taskService: TaskService,
    @inject(TaskWebhookService) private readonly taskWebhookService: TaskWebhookService,
    @inject(ChatHistoryService) private readonly chatHistoryService: ChatHistoryService,
    @inject(ConversationSearchService)
    private readonly conversationSearchService: ConversationSearchService,
    @inject(SessionTodoService) private readonly sessionTodoService: SessionTodoService,
    @inject('RemoteAccessService') private readonly remoteAccessService: RemoteAccessService,
    @inject(ApiKeyService) private readonly apiKeyService: ApiKeyService,
    @inject(AgentSyncService) private readonly agentSyncService: AgentSyncService,
    @inject(LiveStreamControllerService)
    private readonly liveStreamService: LiveStreamControllerService,
    @inject(CameraCaptureService) private readonly cameraCaptureService: CameraCaptureService,
    @inject(RemoteCameraService) private readonly remoteCameraService: RemoteCameraService,
    @inject(DesktopService) private readonly desktopService: DesktopService,
    @inject(AudioRecordingService)
    private readonly audioRecordingService: AudioRecordingService,
    @inject('DesktopAppProfileService')
    private readonly desktopAppProfileService: DesktopAppProfileService,
    @inject(WindowRecordingService)
    private readonly windowRecordingService: WindowRecordingService,
    @inject(ComputerMetricsService)
    private readonly computerMetricsService: ComputerMetricsService,
    @inject(PausedToolService) private readonly toolApprovalService: PausedToolService,
    @inject('SystemSettingsService') private readonly systemSettingsService: SystemSettingsService,
    @inject(PersonalizationService)
    private readonly personalizationService: PersonalizationService,
    @inject('AgentLearningService')
    private readonly agentLearningService?: AgentLearningService
  ) {
    // System runtime tools
    this.listToolsTool = new ListToolNamesTool();
    this.executeToolsTool = new ExecuteToolsTool();
    this.avatarTool = new AvatarTool();
    this.waitTool = new WaitTool();
    this.viewLiveStreamsTool = new ViewLiveStreamsTool(this.streamStateRepository);
    this.emitLiveStreamTool = new EmitLiveStreamTool(this.liveStreamService);
    this.updateSystemTool = new UpdateSystemTool();
    this.cameraTool = new CameraTool(this.cameraCaptureService, this.remoteCameraService);
    this.transcribeAudioTool = new TranscribeAudioTool();
    this.photosTool = new PhotosTool();
    this.passwordsTool = new PasswordsTool();
    this.profileTool = new ProfileTool();
    this.deviceTool = new DeviceTool();
    this.anywhereAccessTool = new AnywhereAccessTool();
    this.completionProofVerifier = new CompletionProofVerifier(
      this.agentService,
      () => this.toolsProviderService,
      undefined,
      undefined,
      undefined,
      workspaceId =>
        new WorkspaceReviewers(container.resolve(FileStorageManager)).selected(workspaceId)
    );

    // Consolidated tools
    // ChatHistoryTool must be created first since ChatTool delegates to it
    this.chatHistoryTool = new ChatHistoryTool(
      this.chatHistoryService,
      this.conversationSearchService
    );
    this.chatTool = new ChatTool(
      this.agentService,
      this.sessionManager,
      this.sessionOrchestrator,
      this.chatHistoryTool
    );
    this.codeTool = new CodeTool();
    this.todoTool = new TodoTool(
      this.sessionTodoService,
      this.chatHistoryService,
      async ({
        agentId,
        sessionId,
        todoId,
        todoContent,
        completionSummary,
        assetUri,
        mimeType,
        thumbnailAssetUri,
        imageUrl,
      }) => {
        return this.verifyCompletedTodo({
          agentId,
          sessionId,
          todoId,
          todoContent,
          completionSummary,
          proofAssetUri: assetUri,
          proofMimeType: mimeType,
          proofThumbnailAssetUri: thumbnailAssetUri,
          imageUrl,
        });
      },
      async ({ agentId, sessionId, todoId, todoContent, cancelledReason, cancelledType }) => {
        const agent = await this.agentService.getAgent(agentId).catch(() => null);
        await this.agentService.sendTodoCancelledPushNotification(
          agentId,
          agent?.name || agentId,
          sessionId,
          todoId,
          todoContent,
          cancelledReason,
          cancelledType
        );
      }
    );
    this.approvalsTool = new ApprovalsTool(
      this.agentService,
      this.toolApprovalService,
      this.systemSettingsService
    );
    this.taskTool = new TaskTool(
      this.taskService,
      this.taskWebhookService,
      this.agentService,
      details => this.verifyCompletedTask(details)
    );
    this.aglitTool = new AglitTool();
    this.publicChatTool = new PublicChatTool(this.remoteAccessService);
    this.createApiKeyTool = new CreateApiKeyTool(this.apiKeyService);
    this.previewAgentTool = new PreviewAgentTool(this.agentSyncService);
    // NOTE: AgentTool is registered by AgentBuilderProvider
    this.desktopSessionTool = new DesktopSessionTool(
      this.desktopService,
      this.windowRecordingService
    );

    // Debug tools (for self-testing and debugging the app)
    this.executeAppJsTool = new ExecuteAppJsTool();
    this.viewAppLogsTool = new ViewAppLogsTool();
    this.emulateVoiceInputTool = new EmulateVoiceInputTool();
  }

  /**
   * Update the ToolsProviderService reference for list_tools
   * Called by FirstPartyToolsProviderService after initialization
   */
  public setToolsProviderService(service: ToolsProviderService): void {
    this.toolsProviderService = service;
    this.listToolsTool.setDependencies?.(service, undefined, undefined, undefined, undefined);
    this.executeToolsTool.setDependencies?.(
      service,
      this.agentService,
      undefined,
      undefined,
      this.chatHistoryService
    );
  }

  private async verifyCompletedTodo(options: {
    agentId: string;
    sessionId: string;
    todoId: string;
    todoContent: string;
    completionSummary: string;
    proofAssetUri?: string;
    proofMimeType?: string;
    proofThumbnailAssetUri?: string;
    imageUrl?: string;
  }): Promise<CompletionProofVerdict> {
    const proofAssetUri = options.proofAssetUri?.trim();
    const proofMimeType = options.proofMimeType?.trim().toLowerCase();
    const hasVideoProof = Boolean(
      proofAssetUri &&
      (proofMimeType?.startsWith('video/') ||
        /\.(?:mp4|mov|m4v|webm)(?:$|[?#])/i.test(proofAssetUri))
    );
    const verdict = await this.completionProofVerifier.verify({
      kind: 'todo',
      sourceAgentId: options.agentId,
      sourceSessionId: options.sessionId,
      itemId: options.todoId,
      title: options.todoContent,
      completionClaim: options.completionSummary,
      proofImageAssetUri: hasVideoProof ? options.imageUrl : proofAssetUri || options.imageUrl,
      proofVideoAssetUri: hasVideoProof ? proofAssetUri : undefined,
    });
    console.info('[SystemTools] Post-completion todo proof assessment', {
      todoId: options.todoId,
      sessionId: options.sessionId,
      verdict: verdict.verdict,
      reason: verdict.reason,
      missingEvidence: verdict.missingEvidence,
    });
    if (verdict.verdict === 'pass') {
      this.recordCompletionProofPass(
        options.agentId,
        options.sessionId,
        options.todoId,
        options.todoContent,
        verdict
      );
      const agent = await this.agentService.getAgent(options.agentId).catch(() => null);
      await this.agentService.sendTodoCompletedPushNotification(
        options.agentId,
        agent?.name || options.agentId,
        options.sessionId,
        options.todoId,
        options.todoContent,
        options.completionSummary,
        options.imageUrl
      );
      return verdict;
    }
    const followUp = formatActionableCompletionProofFollowUp(verdict);
    if (!followUp) {
      console.info('[SystemTools] Completion proof verifier error is observational only', {
        todoId: options.todoId,
        sessionId: options.sessionId,
        verdict: verdict.verdict,
        reason: verdict.reason,
      });
      return verdict;
    }
    const reason = this.formatCompletionProofReopenReason(verdict);
    await this.sessionTodoService.reopenTodo(
      options.agentId,
      options.sessionId,
      options.todoId,
      reason
    );
    const items = await this.sessionTodoService.list(options.agentId, options.sessionId);
    const summary = await this.sessionTodoService.getSummary(options.agentId, options.sessionId);
    emitEventToSession(options.sessionId, {
      type: 'todos_updated',
      data: { items, todos: items, pendingCount: summary.pending, summary },
    });
    await this.sendCompletionProofFollowUp({
      kind: 'todo',
      itemId: options.todoId,
      agentId: options.agentId,
      sessionId: options.sessionId,
      verdict,
      message: followUp,
    });
    return verdict;
  }

  private async verifyCompletedTask(options: {
    task: Task;
    agentId?: string;
    sessionId?: string;
    proofImageAssetUri?: string;
    proofVideoAssetUri?: string;
  }): Promise<void> {
    const agentId = options.agentId?.trim() || ROOT_AGENT_ID;
    const taskRecord = options.task as Record<string, unknown>;
    const completionClaim =
      (typeof taskRecord.resolutionNote === 'string' && taskRecord.resolutionNote.trim()) ||
      (typeof taskRecord.description === 'string' && taskRecord.description.trim()) ||
      options.task.name;
    const verdict = await this.completionProofVerifier.verify({
      kind: 'task',
      sourceAgentId: agentId,
      sourceSessionId: options.sessionId,
      itemId: options.task.id,
      workspaceId: typeof taskRecord.workspaceId === 'string' ? taskRecord.workspaceId : undefined,
      title: options.task.name,
      completionClaim,
      proofImageAssetUri: options.proofImageAssetUri,
      proofVideoAssetUri: options.proofVideoAssetUri,
    });
    console.info('[SystemTools] Post-completion task proof assessment', {
      taskId: options.task.id,
      sessionId: options.sessionId,
      verdict: verdict.verdict,
      reason: verdict.reason,
      missingEvidence: verdict.missingEvidence,
    });
    if (verdict.verdict === 'pass') {
      this.recordCompletionProofPass(
        agentId,
        options.sessionId,
        options.task.id,
        options.task.name,
        verdict
      );
      return;
    }
    const followUp = formatActionableCompletionProofFollowUp(verdict);
    if (!followUp) {
      console.info('[SystemTools] Completion proof verifier error is observational only', {
        taskId: options.task.id,
        sessionId: options.sessionId,
        verdict: verdict.verdict,
        reason: verdict.reason,
      });
      return;
    }
    await this.taskService.updateTask(options.task.id, {
      status: 'active',
      resolution: null,
      resolutionNote: this.formatCompletionProofReopenReason(verdict),
    });
    await this.sendCompletionProofFollowUp({
      kind: 'task',
      itemId: options.task.id,
      agentId,
      sessionId: options.sessionId,
      verdict,
      message: followUp,
    });
  }

  private formatCompletionProofReopenReason(verdict: CompletionProofVerdict): string {
    const missing = verdict.missingEvidence.map(item => item.trim()).filter(Boolean);
    return [
      `Completion proof review failed: ${verdict.reason}`,
      missing.length > 0 ? `Missing evidence: ${missing.join('; ')}` : undefined,
    ]
      .filter(Boolean)
      .join('\n');
  }

  private recordCompletionProofPass(
    agentId: string,
    sessionId: string | undefined,
    itemId: string,
    title: string,
    verdict: CompletionProofVerdict
  ): void {
    if (!sessionId || !verdict.reviewer) return;
    const { sessionPath } = this.ensureSessionPaths(agentId, sessionId);
    const id = `review-${createHash('sha256')
      .update(JSON.stringify([sessionId, itemId, verdict.reviewer, verdict.reason]))
      .digest('hex')
      .slice(0, 24)}`;
    if (
      readRecentSessionTimelineEntries(sessionPath, { limit: 80 }).some(
        entry => (entry.metadata as Record<string, unknown> | undefined)?.clientMessageId === id
      )
    )
      return;
    const message = {
      role: 'assistant' as const,
      content: `Reviewed “${title}”: ${verdict.reason}`,
      timestamp: new Date().toISOString(),
      metadata: {
        messageType: 'message',
        source: 'completion_proof_review',
        clientMessageId: id,
        author: verdict.reviewer,
      },
    };
    appendSessionTimelineEntry(sessionPath, message);
    emitEventToSession(sessionId, { type: 'message_added', message });
  }

  private async sendCompletionProofFollowUp(options: {
    kind: 'todo' | 'task';
    itemId: string;
    agentId: string;
    sessionId?: string;
    verdict: CompletionProofVerdict;
    message: string;
  }): Promise<void> {
    if (!options.sessionId || !this.toolsProviderService || !options.message.trim()) {
      return;
    }

    const missing = options.verdict.missingEvidence.map(item => item.trim()).filter(Boolean);
    const dedupeKey = [
      options.sessionId,
      options.verdict.reviewId,
      options.verdict.reviewer?.id,
      options.kind,
      options.itemId,
      options.verdict.reason,
      ...missing,
    ].join(':');
    if (this.completionProofFollowUpsSent.has(dedupeKey)) return;
    this.completionProofFollowUpsSent.add(dedupeKey);
    while (this.completionProofFollowUpsSent.size > 256) {
      const oldest = this.completionProofFollowUpsSent.values().next().value as string | undefined;
      if (!oldest) break;
      this.completionProofFollowUpsSent.delete(oldest);
    }

    const message = options.message.trim();

    try {
      const result = await this.toolsProviderService.executeTool(
        'p1_chat',
        {
          action: 'queue_message',
          message,
          agent_id: options.agentId,
          session_id: options.sessionId,
          focus: false,
          resume_inactive_session: true,
          client_message_id: `completion-proof-follow-up-${createHash('sha256').update(dedupeKey).digest('hex')}`,
          x_aglit_ai_tool_reason: 'Request better completion proof',
          x_aglit_ai_risk_score: 10,
        },
        {
          id: `completion-proof-follow-up:${Date.now()}:${randomUUID()}`,
          agentId: options.agentId,
          sessionId: options.sessionId,
          hiddenFromConversation: false,
          metadata: {
            completionProofFollowUp: true,
            reviewerAuthor: options.verdict.reviewer,
            userInitiated: true,
            sourceKind: options.kind,
            sourceItemId: options.itemId,
          },
        }
      );
      if (result.isError) {
        throw new Error('The completion proof follow-up could not be delivered.');
      }
    } catch (error) {
      this.completionProofFollowUpsSent.delete(dedupeKey);
      throw error;
    }
  }

  getTools(): ProviderTool[] {
    // System runtime tools (only those with schemas)
    const systemRuntimeTools = [
      this.cameraTool,
      this.photosTool,
      this.passwordsTool,
      this.deviceTool,
      this.viewLiveStreamsTool,
    ].map(tool => this.toProviderTool(tool));

    // Consolidated tools (Builder category)
    // NOTE: AgentTool, McpTool, and ToolTool are registered by AgentBuilderProvider
    // NOTE: createApiKeyTool, previewAgentTool are NOT in schema
    const consolidatedBuilderTools = [
      { ...this.toProviderTool(this.chatTool), categories: ['Builder'] },
      { ...this.toProviderTool(this.codeTool), categories: ['Builder', 'Terminal'] },
      { ...this.toProviderTool(this.todoTool), categories: ['System'] },
      { ...this.toProviderTool(this.approvalsTool), categories: ['System'] },
      { ...this.toProviderTool(this.taskTool), categories: ['Builder'] },
      { ...this.toProviderTool(this.aglitTool), categories: ['Builder'] },
      // NOTE: publicChatTool is NOT registered separately - its publish/unpublish actions
      // are handled by chatTool which delegates to publicChatTool internally
      { ...this.toProviderTool(this.profileTool), categories: ['System'] },
    ];

    // Entity memory tools (consolidated action-based tool)
    // p1_memory is the unified tool with type: 'app' | 'website'
    const memoryTools: ProviderTool[] = [this.schemaTool('p1_memory')];

    // Core consolidated tool (speak, wait, respond_to_user, approve, reject, stop_session, update)
    const coreTool = this.schemaTool('p1_system');

    // Remote tool (only for remote MCP access - web/mobile clients)
    const remoteTool = this.schemaTool('p1_remote');

    const tools: ProviderTool[] = [
      // System runtime tools first
      ...systemRuntimeTools,
      // Core consolidated tool (speak, wait, respond_to_user, approve, reject, stop_session, update)
      coreTool,
      // Remote tool (for remote MCP access)
      remoteTool,
      // Consolidated builder tools
      ...consolidatedBuilderTools,
      // Entity memory tools
      ...memoryTools,
    ];

    return tools.map(tool => {
      const { providerType, providerName } = deriveProviderMetadata(tool.id);
      return {
        ...tool,
        providerId: providerType,
        providerType,
        providerName,
      };
    });
  }

  async executeTool(
    toolName: string,
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    switch (toolName) {
      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      // SYSTEM RUNTIME TOOLS
      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      case 'p1_camera':
      case 'p1_system_camera':
        return this.cameraTool.execute(args, context);

      case 'p1_photos':
        return this.photosTool.execute(args, context);
      case 'p1_device':
        return this.deviceTool.execute(args, context);
      case 'p1_livestream': {
        const action = typeof args?.action === 'string' ? args.action : 'view';
        switch (action) {
          case 'emit_frame': {
            const { action: _action, ...emitArgs } = args ?? {};
            return this.emitLiveStreamTool.execute(emitArgs as any, context);
          }
          case 'expand':
            return this.handleExpandLiveStream(args, context);
          case 'focus':
            return this.handleFocusLiveStream(args, context);
          default:
            return this.viewLiveStreamsTool.execute(args, context);
        }
      }

      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      // CONSOLIDATED CORE TOOL
      // Routes based on action: speak, wait, respond_to_user, approve, reject, stop_session, update
      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      case 'p1_system': {
        const action =
          (args.action as string | undefined) ??
          (typeof (args as { finalMessage?: unknown }).finalMessage === 'string'
            ? 'respond_to_user'
            : undefined);
        switch (action) {
          case 'speak':
            return this.avatarTool.execute(args, context);
          case 'list_tools':
            return this.listToolsTool.execute(args, context);
          case 'enable_anywhere_access':
          case 'disable_anywhere_access':
          case 'enable_anywhere_access_two_factor':
          case 'disable_anywhere_access_two_factor':
          case 'get_device_metadata':
            return this.anywhereAccessTool.execute(args, context);
          case 'view_action_input_schema':
            return this.handleViewActionInputSchema(args, context);
          case 'get_system_prompt':
            return this.getSystemPrompt(args, context);
          case 'execute_tools':
            return this.createErrorResult(
              'p1_system action=execute_tools is temporarily disabled. Call each needed tool directly, one at a time, and inspect each result before continuing.',
              {
                action: 'execute_tools',
                disabled: true,
                hint: 'Do not retry execute_tools. Use direct p1_* or custom_* tool calls instead.',
              }
            );
          case 'wait':
            return this.waitTool.execute(args, context);
          case 'respond_to_user':
            return this.finalizeTask(args, context);
          case 'release_provider':
            return this.handleReleaseProvider(args, context);
          case 'set_chat_title':
            return this.handleSetChatTitle(args, context);
          case 'approve':
          case 'reject':
            return this.handleToolApproval(args, context);
          case 'stop_session':
            return this.handleStopSession(args, context);
          case 'update':
            return this.updateSystemTool.execute(args, context);
          case 'replay_speech':
            return this.handleReplaySpeech(args, context);
          case 'view_speech':
            return this.viewSpeech(args, context);
          case 'list_speech_clips':
            return this.handleListSpeechClips(args, context);
          case 'view_tool_result':
            return this.handleViewToolResult(args, context);
          case 'play_audio':
            return this.handlePlayAudio(args, context);
          case 'play_video':
            return this.handlePlayVideo(args, context);
          case 'start_audio_recording':
            return this.handleStartAudioRecording(args, context);
          case 'end_audio_recording':
            return this.handleEndAudioRecording(args, context);
          case 'transcribe_audio':
            return this.transcribeAudioTool.execute(args, context);
          case 'request_clarification':
            return this.handleRequestClarification(args, context);
          case 'execute_app_js':
            return this.executeAppJsTool.execute(args, context);
          case 'view_app_logs':
            return this.viewAppLogsTool.execute(args, context);
          case 'emulate_voice_input':
            return this.emulateVoiceInputTool.execute(args, context);
          case 'get_home_background_history':
            return this.handleGetHomeBackgroundHistory(args, context);
          case 'get_current_home_background':
            return this.handleGetCurrentHomeBackground(args, context);
          case 'update_home_background':
            return this.handleUpdateHomeBackground(args, context);
          case 'remove_home_background':
            return this.handleRemoveHomeBackground(args, context);
          case 'update_home_music':
            return this.handleUpdateHomeMusic(args, context);
          case 'remove_home_music':
            return this.handleRemoveHomeMusic(args, context);
          case 'update_home_theme':
            return this.handleUpdateHomeTheme(args, context);
          case 'create_api_key':
            return this.createApiKeyTool.execute(args, context);
          case 'preview_agent':
            return this.previewAgentTool.execute(args as any, context);
          case 'get_chat_config': {
            const normalizedArgs = {
              action: 'get_config' as const,
              agent_id: args.agentId ?? context?.agentId,
            };
            return this.handleGetConfig(normalizedArgs, context);
          }
          case 'update_chat_config': {
            const normalizedArgs = {
              action: 'update_config' as const,
              agent_id: args.agentId ?? context?.agentId,
              preferences: args.preferences,
              require_api_key: args.requireApiKey,
              auth_mode: args.authMode,
              allowed_email_patterns: args.allowedEmailPatterns,
              custom_theme_css: args.customThemeCss,
              initial_message: args.initialMessage,
              default_voice_mode: args.defaultVoiceMode,
            };
            return this.handleUpdateConfig(normalizedArgs, context);
          }
          case 'computer_metrics':
            return this.handleComputerMetrics();
          case 'list_deep_links':
            return this.handleListDeepLinks();
          case 'open_deep_link':
            return this.handleOpenDeepLink(args);
          default:
            return {
              content: [{ type: 'text', text: `Unknown p1_system action: ${action}` }],
              isError: true,
            };
        }
      }

      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      // REMOTE TOOL
      // Only available via remote access (not in local desktop sessions)
      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      case 'p1_remote': {
        const remoteAction = args.action as string;
        switch (remoteAction) {
          case 'copy_message': {
            const messageType = args.type as 'assistant_response' | 'user_message';
            const role = messageType === 'assistant_response' ? 'assistant' : 'user';
            return this.mcpCopyMessage(role, args, context);
          }
          case 'stop_session':
            return this.handleStopSession(args, context);
          case 'get_system_prompt':
            return this.getSystemPrompt(args, context);
          default:
            return {
              content: [{ type: 'text', text: `Unknown p1_remote action: ${remoteAction}` }],
              isError: true,
            };
        }
      }

      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      // CONSOLIDATED TOOLS
      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      case 'p1_chat':
      case 'p1_system_chat': {
        // Route publish/unpublish actions to publicChatTool
        const chatAction = (args as P1ChatInput).action;
        if (chatAction === 'publish' || chatAction === 'unpublish') {
          return this.publicChatTool.execute(
            args as Extract<P1ChatInput, { action: 'publish' | 'unpublish' }>,
            context
          );
        }
        // Route get_config/update_config actions to RemoteAccessService
        if (chatAction === 'get_config') {
          return this.handleGetConfig(
            args as Extract<P1ChatInput, { action: 'get_config' }>,
            context
          );
        }
        if (chatAction === 'update_config') {
          return this.handleUpdateConfig(
            args as Extract<P1ChatInput, { action: 'update_config' }>,
            context
          );
        }
        return this.chatTool.execute(args as P1ChatInput, context);
      }
      case 'p1_code':
        return this.codeTool.execute(args, context);

      case 'p1_todo': {
        const result = await this.todoTool.execute(args as P1TodoInput, context);
        // Emit event to update UI for add/mark_done actions
        const action = (args as P1TodoInput).action;
        if (context?.sessionId && (action === 'add' || action === 'mark_done')) {
          void this.emitTodosUpdated(context.agentId, context.sessionId);
        }
        return result;
      }

      case 'p1_approvals':
        return this.approvalsTool.execute(args as any, context);

      case 'p1_task':
        return this.taskTool.execute(args, context);

      case 'p1_workspaces':
        return this.aglitTool.execute(args, context);

      case 'p1_system_public_chat':
        // Cast to P1ChatInput since PublicChatTool only handles publish/unpublish actions
        return this.publicChatTool.execute(
          args as unknown as Extract<P1ChatInput, { action: 'publish' | 'unpublish' }>,
          context
        );

      // Handle publish/unpublish as part of p1_chat (new consolidated tool)
      // Note: p1_chat is handled above - these are additional cases for backward compat

      // NOTE: p1_system_agent is handled by AgentBuilderProvider

      case 'p1_profile':
        return this.profileTool.execute(args, context);

      case 'p1_passwords':
        return this.passwordsTool.execute(args, context);

      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      // ENTITY MEMORY TOOLS
      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      case 'p1_memory': {
        // Unified memory tool - routes based on type
        const action = args.action as string | undefined;
        if (action === 'get_learning_proposals') {
          return this.getLearningProposals();
        }
        if (action === 'search') {
          return this.searchMemories(args);
        }
        const memType = args.type as 'app' | 'website';
        if (memType === 'app') {
          return this.handleAppMemoryAction(args);
        } else if (memType === 'website') {
          return this.handleWebsiteMemoryAction(args);
        }
        return {
          content: [
            { type: 'text', text: `Invalid memory type: ${memType}. Use 'app' or 'website'.` },
          ],
          isError: true,
        };
      }

      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      // REMOTE MCP ONLY TOOLS
      // (Not exposed via getTools(), only called by MCP HTTP router)
      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      case 'p1_system_start_session':
        return this.mcpStartSession(args, context);

      case 'p1_system_copy_user_message':
        return this.mcpCopyMessage('user', args, context);

      case 'p1_system_copy_assistant_response':
        return this.mcpCopyMessage('assistant', args, context);

      case 'p1_system_stop_session':
        return this.handleStopSession(args, context);

      case 'p1_system_tool_approval':
        return this.handleToolApproval(args, context);

      default:
        throw new Error(`Unknown system tool: ${toolName}`);
    }
  }

  private async mcpStartSession(
    _args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (!context?.agentId) {
      return {
        content: [
          {
            type: 'text',
            text: 'Cannot start a remote session without an agent context.',
          },
        ],
        isError: true,
      };
    }

    const agent = await this.agentService.getAgent(context.agentId).catch(() => null);
    const sessionId = `remote-${randomUUID()}`;

    try {
      await this.remoteMcpSessionService.ensureActiveSession({
        agentId: context.agentId,
        sessionId,
        agentName: agent?.name,
        agentDescription: agent?.description,
        toolIds: agent?.toolIds,
        agentVersion: agent?.version ?? null,
      });
    } catch (error) {
      console.warn('âš ï¸ [SystemToolsProvider] Failed to initialize remote MCP session:', error);
    }

    const payload = {
      x_aglit_session_id: sessionId,
      instructions:
        'Store this value and include it under the x_aglit_session_id field for every subsequent tool call.',
    };

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(payload, null, 2),
        },
      ],
      isError: false,
      metadata: {
        sessionId,
      },
    };
  }

  private async getSystemPrompt(
    _args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      if (!context?.agentId) {
        return {
          content: [
            {
              type: 'text',
              text: 'No agent context available - cannot retrieve system prompt',
            },
          ],
          isError: true,
        };
      }

      const agent = await this.agentService.getAgent(context.agentId);

      if (!agent) {
        return {
          content: [
            {
              type: 'text',
              text: `Agent '${context.agentId}' not found in default agents configuration`,
            },
          ],
          isError: true,
        };
      }

      let memoryText: string | null = null;
      try {
        if (agent.memoryEnabled !== false) {
          memoryText = await readAgentMemories(context.agentId);
        }
      } catch (error) {
        console.warn(
          `âš ï¸ [SystemToolsProvider] Failed to load memories for agent ${context.agentId}:`,
          error
        );
      }

      const systemPrompt =
        buildSystemPromptWithAssets(agent, memoryText) ||
        `You are ${agent.name || context.agentId}`;

      const memorySection = this.formatMemoriesForPrompt(memoryText);

      const sessionId =
        context?.sessionId || `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

      const contentLines = [
        `**Agent:** ${agent.name || context.agentId}`,
        '',
        '**System Prompt:**',
        '',
        `${systemPrompt}. Respond in plain text only, do not create any interactive artifact or side panel.`,
        '',
        '**Stored Memories (verified from past sessions â€” always check these first):**',
        '',
        memorySection,
        '',
        memoryText
          ? 'Optionally use `p1_system` with action `respond_to_user` to add/update/delete global memories when you learn durable preferences.'
          : 'Global memories are empty. Add them only when you learn durable preferences worth reusing.',
        '',
        '**Session Storage:**',
        '',
        'All session data for this agent is stored at `~/.aglit-ai/sessions/` (relative to your container home directory).',
        'This includes terminal sessions, browser recordings, desktop captures, screenshots, and network traces from all past sessions.',
        'You can access these files directly using terminal tools or file operations to review past sessions and learn from previous interactions.',
        '',
        `**Session ID:** ${sessionId}`,
      ];

      return {
        content: [
          {
            type: 'text',
            text: contentLines.join(''),
          },
        ],
        isError: false,
        _meta: {
          systemPrompt,
          sessionId,
          memories: memoryText,
        },
      };
    } catch (error) {
      return {
        content: [
          {
            type: 'text',
            text: `Failed to get system prompt: ${error}`,
          },
        ],
        isError: true,
      };
    }
  }

  private async handleUpdateHomeBackground(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const scopeId = this.resolveHomePersonalizationScopeId(args);
    const rawItems =
      Array.isArray(args.items) || Array.isArray(args.backgrounds)
        ? Array.isArray(args.items)
          ? args.items
          : args.backgrounds
        : typeof args.filePath === 'string'
          ? [args]
          : null;
    if (!rawItems) {
      return this.createErrorResult('items is required and must be an array.', {
        windowId: 'system',
        agentId: scopeId,
      });
    }

    try {
      const items: PersonalizationBackgroundInputItem[] = rawItems.map((item: unknown) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new Error('Each background item must be an object.');
        }
        const candidate = item as Record<string, unknown>;
        const filePath = typeof candidate.filePath === 'string' ? candidate.filePath.trim() : '';
        const mediaTypeRaw = candidate.mediaType;
        if (!filePath) {
          throw new Error('Each background item requires filePath.');
        }
        if (mediaTypeRaw !== 'image' && mediaTypeRaw !== 'video') {
          throw new Error('Each background item requires mediaType "image" or "video".');
        }
        const mediaType = mediaTypeRaw === 'video' ? 'video' : 'image';
        return {
          filePath,
          mediaType,
          ...(typeof candidate.prompt === 'string' && candidate.prompt.trim().length > 0
            ? { prompt: candidate.prompt.trim() }
            : {}),
          ...(typeof candidate.provider === 'string' && candidate.provider.trim().length > 0
            ? { provider: candidate.provider.trim() }
            : {}),
          ...(typeof candidate.imageGenProvider === 'string' &&
          candidate.imageGenProvider.trim().length > 0
            ? { imageGenProvider: candidate.imageGenProvider.trim() }
            : {}),
          ...(typeof candidate.toolName === 'string' && candidate.toolName.trim().length > 0
            ? { toolName: candidate.toolName.trim() }
            : typeof candidate.tool === 'string' && candidate.tool.trim().length > 0
              ? { toolName: candidate.tool.trim() }
              : {}),
          ...(candidate.source === 'generated' || candidate.source === 'photo_edit'
            ? { source: candidate.source }
            : {}),
          ...(typeof candidate.thumbnailFilePath === 'string' &&
          candidate.thumbnailFilePath.trim().length > 0
            ? { thumbnailFilePath: candidate.thumbnailFilePath.trim() }
            : {}),
          ...(typeof candidate.locationLabel === 'string' &&
          candidate.locationLabel.trim().length > 0
            ? { locationLabel: candidate.locationLabel.trim() }
            : {}),
          ...(typeof candidate.specialEventLabel === 'string' &&
          candidate.specialEventLabel.trim().length > 0
            ? { specialEventLabel: candidate.specialEventLabel.trim() }
            : {}),
          ...(typeof candidate.originalPhotoFilePath === 'string' &&
          candidate.originalPhotoFilePath.trim().length > 0
            ? { originalPhotoFilePath: candidate.originalPhotoFilePath.trim() }
            : {}),
        };
      });
      const personalization = await this.personalizationService.setHomeBackgrounds({
        scopeId,
        items,
      });

      return this.createSuccessResult(
        {
          success: true,
          scopeId,
          backgrounds: personalization.backgrounds ?? [],
          personalization,
        },
        'Updated home backgrounds for the current Aglit.'
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to update home background.',
        { windowId: 'system', agentId: scopeId }
      );
    }
  }

  private async handleGetHomeBackgroundHistory(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const scopeId = this.resolveHomePersonalizationScopeId(args);
    const originalPhotoFilePath =
      typeof args.originalPhotoFilePath === 'string' && args.originalPhotoFilePath.trim().length > 0
        ? args.originalPhotoFilePath.trim()
        : typeof args.filePath === 'string' && args.filePath.trim().length > 0
          ? args.filePath.trim()
          : undefined;
    const provider =
      typeof args.provider === 'string' && args.provider.trim().length > 0
        ? args.provider.trim()
        : undefined;
    const toolName =
      typeof args.toolName === 'string' && args.toolName.trim().length > 0
        ? args.toolName.trim()
        : typeof args.tool === 'string' && args.tool.trim().length > 0
          ? args.tool.trim()
          : undefined;
    const limit =
      typeof args.limit === 'number' && Number.isFinite(args.limit) ? args.limit : undefined;

    try {
      const entries = await this.personalizationService.getBackgroundHistory(scopeId, {
        originalPhotoFilePath,
        provider,
        toolName,
        limit,
      });

      return this.createSuccessResult(
        {
          success: true,
          action: 'get_home_background_history',
          scopeId,
          hasBeenProcessed: entries.length > 0,
          count: entries.length,
          entries,
        },
        'Retrieved home background history for the current Aglit.'
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to read home background history.',
        { windowId: 'system', agentId: scopeId }
      );
    }
  }

  private async handleRemoveHomeBackground(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const scopeId = this.resolveHomePersonalizationScopeId(args);
    const filePath =
      typeof args.filePath === 'string' && args.filePath.trim().length > 0
        ? args.filePath.trim()
        : undefined;
    const assetUrl =
      typeof args.assetUrl === 'string' && args.assetUrl.trim().length > 0
        ? args.assetUrl.trim()
        : undefined;

    if (!filePath && !assetUrl) {
      return this.createErrorResult('filePath or assetUrl is required.', {
        windowId: 'system',
        agentId: scopeId,
      });
    }

    try {
      const personalization = await this.personalizationService.removeHomeBackground({
        scopeId,
        ...(filePath ? { filePath } : {}),
        ...(assetUrl ? { assetUrl } : {}),
      });

      return this.createSuccessResult(
        {
          success: true,
          scopeId,
          backgrounds: personalization.backgrounds ?? [],
          personalization,
        },
        'Removed home background for the current Aglit.'
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to remove home background.',
        { windowId: 'system', agentId: scopeId }
      );
    }
  }

  private async handleGetCurrentHomeBackground(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const scopeId = this.resolveHomePersonalizationScopeId(args);

    try {
      const background = await this.personalizationService.getCurrentBackground(scopeId);

      return this.createSuccessResult(
        {
          success: true,
          action: 'get_current_home_background',
          scopeId,
          background,
          hasBackground: background !== null,
        },
        background
          ? 'Retrieved current home background for the current Aglit.'
          : 'No current home background is set for the current Aglit.'
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to read current home background.',
        { windowId: 'system', agentId: scopeId }
      );
    }
  }

  private async handleUpdateHomeMusic(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const scopeId = this.resolveHomePersonalizationScopeId(args);
    const rawItems =
      Array.isArray(args.items) || Array.isArray(args.music)
        ? Array.isArray(args.items)
          ? args.items
          : args.music
        : typeof args.filePath === 'string'
          ? [args]
          : null;
    if (!rawItems) {
      return this.createErrorResult('items is required and must be an array.', {
        windowId: 'system',
        agentId: scopeId,
      });
    }

    try {
      const items: PersonalizationMusicInputItem[] = rawItems.map((item: unknown) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          throw new Error('Each music item must be an object.');
        }
        const candidate = item as Record<string, unknown>;
        const filePath = typeof candidate.filePath === 'string' ? candidate.filePath.trim() : '';
        const spotifyTrackUrl =
          typeof candidate.spotifyTrackUrl === 'string' ? candidate.spotifyTrackUrl.trim() : '';
        const albumArtFilePath =
          typeof candidate.albumArtFilePath === 'string' &&
          candidate.albumArtFilePath.trim().length > 0
            ? candidate.albumArtFilePath.trim()
            : typeof candidate.thumbnailFilePath === 'string' &&
                candidate.thumbnailFilePath.trim().length > 0
              ? candidate.thumbnailFilePath.trim()
              : '';
        const albumArtUrl =
          typeof candidate.albumArtUrl === 'string' && candidate.albumArtUrl.trim().length > 0
            ? candidate.albumArtUrl.trim()
            : typeof candidate.thumbnailUrl === 'string' && candidate.thumbnailUrl.trim().length > 0
              ? candidate.thumbnailUrl.trim()
              : '';
        if (!filePath && !spotifyTrackUrl) {
          throw new Error(
            'Each music item requires either filePath (downloaded audio) or spotifyTrackUrl.'
          );
        }
        const title = typeof candidate.title === 'string' ? candidate.title.trim() : '';
        const prompt = typeof candidate.prompt === 'string' ? candidate.prompt.trim() : '';
        if (filePath && !title) {
          throw new Error('Each generated/local music item requires title.');
        }
        if (filePath && !prompt) {
          throw new Error('Each generated/local music item requires prompt.');
        }
        return {
          ...(filePath ? { filePath } : {}),
          ...(prompt ? { prompt } : {}),
          ...(typeof candidate.provider === 'string' && candidate.provider.trim().length > 0
            ? { provider: candidate.provider.trim() }
            : {}),
          ...(title ? { title } : {}),
          ...(typeof candidate.artist === 'string' && candidate.artist.trim().length > 0
            ? { artist: candidate.artist.trim() }
            : {}),
          ...(candidate.source === 'generated' ||
          candidate.source === 'spotify' ||
          candidate.source === 'mixed' ||
          candidate.source === 'local'
            ? { source: candidate.source }
            : {}),
          ...(spotifyTrackUrl ? { spotifyTrackUrl } : {}),
          ...(typeof candidate.spotifyEmbedUrl === 'string' &&
          candidate.spotifyEmbedUrl.trim().length > 0
            ? { spotifyEmbedUrl: candidate.spotifyEmbedUrl.trim() }
            : {}),
          ...(albumArtFilePath ? { albumArtFilePath } : {}),
          ...(albumArtUrl ? { albumArtUrl } : {}),
          ...(typeof candidate.originalAudioFilePath === 'string' &&
          candidate.originalAudioFilePath.trim().length > 0
            ? { originalAudioFilePath: candidate.originalAudioFilePath.trim() }
            : {}),
        };
      });
      const personalization = await this.personalizationService.setHomeMusic({
        scopeId,
        items,
      });

      return this.createSuccessResult(
        {
          success: true,
          scopeId,
          music: personalization.music ?? [],
          personalization,
        },
        'Updated home music list for the current Aglit.'
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to update home music.',
        { windowId: 'system', agentId: scopeId }
      );
    }
  }

  private async handleRemoveHomeMusic(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const scopeId = this.resolveHomePersonalizationScopeId(args);
    const filePath =
      typeof args.filePath === 'string' && args.filePath.trim().length > 0
        ? args.filePath.trim()
        : undefined;
    const assetUrl =
      typeof args.assetUrl === 'string' && args.assetUrl.trim().length > 0
        ? args.assetUrl.trim()
        : undefined;

    if (!filePath && !assetUrl) {
      return this.createErrorResult('filePath or assetUrl is required.', {
        windowId: 'system',
        agentId: scopeId,
      });
    }

    try {
      const personalization = await this.personalizationService.removeHomeMusic({
        scopeId,
        ...(filePath ? { filePath } : {}),
        ...(assetUrl ? { assetUrl } : {}),
      });

      return this.createSuccessResult(
        {
          success: true,
          scopeId,
          music: personalization.music ?? [],
          personalization,
        },
        'Removed home music for the current Aglit.'
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to remove home music.',
        { windowId: 'system', agentId: scopeId }
      );
    }
  }

  private async handleUpdateHomeTheme(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const scopeId = this.resolveHomePersonalizationScopeId(args);

    try {
      const rawTheme =
        args.theme && typeof args.theme === 'object' && !Array.isArray(args.theme)
          ? (args.theme as Record<string, unknown>)
          : {};
      const theme: HomePersonalizationTheme = {
        ...(Array.isArray(rawTheme.accentGradient)
          ? {
              accentGradient: rawTheme.accentGradient.filter(
                (value): value is string => typeof value === 'string'
              ),
            }
          : Array.isArray(args.accentGradient)
            ? {
                accentGradient: args.accentGradient.filter(
                  (value: unknown): value is string => typeof value === 'string'
                ),
              }
            : {}),
        ...(Array.isArray(rawTheme.buttonGradient)
          ? {
              buttonGradient: rawTheme.buttonGradient.filter(
                (value): value is string => typeof value === 'string'
              ),
            }
          : Array.isArray(args.buttonGradient)
            ? {
                buttonGradient: args.buttonGradient.filter(
                  (value: unknown): value is string => typeof value === 'string'
                ),
              }
            : {}),
        ...(typeof rawTheme.surfaceTint === 'string'
          ? { surfaceTint: rawTheme.surfaceTint }
          : typeof args.surfaceTint === 'string'
            ? { surfaceTint: args.surfaceTint }
            : {}),
        ...(typeof rawTheme.borderColor === 'string'
          ? { borderColor: rawTheme.borderColor }
          : typeof args.borderColor === 'string'
            ? { borderColor: args.borderColor }
            : {}),
        ...(typeof rawTheme.titleColor === 'string'
          ? { titleColor: rawTheme.titleColor }
          : typeof args.titleColor === 'string'
            ? { titleColor: args.titleColor }
            : {}),
        ...(typeof rawTheme.subtitleColor === 'string'
          ? { subtitleColor: rawTheme.subtitleColor }
          : typeof args.subtitleColor === 'string'
            ? { subtitleColor: args.subtitleColor }
            : {}),
        ...(typeof rawTheme.composerBackground === 'string'
          ? { composerBackground: rawTheme.composerBackground }
          : typeof args.composerBackground === 'string'
            ? { composerBackground: args.composerBackground }
            : {}),
        ...(typeof rawTheme.composerBorderColor === 'string'
          ? { composerBorderColor: rawTheme.composerBorderColor }
          : typeof args.composerBorderColor === 'string'
            ? { composerBorderColor: args.composerBorderColor }
            : {}),
        ...(typeof rawTheme.titleFontFamily === 'string'
          ? { titleFontFamily: rawTheme.titleFontFamily }
          : typeof args.titleFontFamily === 'string'
            ? { titleFontFamily: args.titleFontFamily }
            : {}),
        ...(typeof rawTheme.bodyFontFamily === 'string'
          ? { bodyFontFamily: rawTheme.bodyFontFamily }
          : typeof args.bodyFontFamily === 'string'
            ? { bodyFontFamily: args.bodyFontFamily }
            : {}),
        ...(typeof args.accentPreset === 'string'
          ? { accentPreset: args.accentPreset as HomePersonalizationTheme['accentPreset'] }
          : {}),
        ...(typeof args.tintPreset === 'string'
          ? { tintPreset: args.tintPreset as HomePersonalizationTheme['tintPreset'] }
          : {}),
        ...(typeof args.titleFont === 'string'
          ? { titleFont: args.titleFont as HomePersonalizationTheme['titleFont'] }
          : {}),
        ...(typeof args.bodyFont === 'string'
          ? { bodyFont: args.bodyFont as HomePersonalizationTheme['bodyFont'] }
          : {}),
      };
      const personalization = await this.personalizationService.setHomeTheme({
        scopeId,
        theme,
      });

      return this.createSuccessResult(
        {
          success: true,
          scopeId,
          theme: personalization.theme,
          personalization,
        },
        'Updated home theme for the current Aglit.'
      );
    } catch (error) {
      return this.createErrorResult(
        error instanceof Error ? error.message : 'Failed to update home theme.',
        { windowId: 'system', agentId: scopeId }
      );
    }
  }

  private createSuccessResult(data: any, message: string): CallToolResult {
    return {
      content: [{ type: 'text', text: message }],
      isError: false,
      _meta: {
        windowId: 'system',
        result: data,
      },
    };
  }

  private createErrorResult(error: string, meta?: Record<string, unknown>): CallToolResult {
    return {
      content: [{ type: 'text', text: error }],
      isError: true,
      _meta: {
        windowId: 'system',
        error,
        ...(meta ?? {}),
      },
    };
  }

  private async handleViewActionInputSchema(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (!this.toolsProviderService) {
      return this.createErrorResult(
        'Tool schema lookup is unavailable because ToolsProviderService is not initialized.'
      );
    }

    const toolName =
      typeof args.tool_name === 'string' && args.tool_name.trim().length > 0
        ? args.tool_name.trim()
        : typeof args.toolName === 'string' && args.toolName.trim().length > 0
          ? args.toolName.trim()
          : '';
    if (!toolName) {
      return this.createErrorResult('tool_name is required.');
    }

    const requestedAction =
      typeof args.tool_action === 'string' && args.tool_action.trim().length > 0
        ? args.tool_action.trim()
        : typeof args.toolAction === 'string' && args.toolAction.trim().length > 0
          ? args.toolAction.trim()
          : undefined;

    const allTools = await this.toolsProviderService.getAllProviderTools();
    const resolvedTool = this.resolveToolByName(allTools, toolName);
    if (!resolvedTool) {
      return this.createErrorResult(`Tool not found: ${toolName}`);
    }

    const osFilteredInputSchema = filterSchemaActionsForOs(
      resolvedTool.inputSchema,
      process.platform
    );
    const callableInputSchema = enforceReasonRequirementOnSchema(osFilteredInputSchema);
    const filteredInputSchema = this.compactFilteredActionSchema(
      requestedAction
        ? filterInputSchemaByAllowedActions(callableInputSchema, [requestedAction])
        : callableInputSchema
    );
    const availableActions = this.extractSchemaActions(callableInputSchema);

    if (
      requestedAction &&
      availableActions.length > 0 &&
      !availableActions.includes(requestedAction.trim().toLowerCase())
    ) {
      return this.createErrorResult(
        `Action "${requestedAction}" is not available on ${resolvedTool.id}.${availableActions.length > 0 ? ` Available actions: ${availableActions.join(', ')}` : ''}`
      );
    }

    const filteredOutputSchema = this.compactFilteredActionSchema(
      requestedAction
        ? filterInputSchemaByAllowedActions(
            filterSchemaActionsForOs(resolvedTool.outputSchema, process.platform),
            [requestedAction]
          )
        : filterSchemaActionsForOs(resolvedTool.outputSchema, process.platform)
    );

    const result = {
      action: 'view_action_input_schema',
      success: true,
      toolName: resolvedTool.id,
      ...(requestedAction ? { toolAction: requestedAction } : {}),
      displayName: resolvedTool.displayName || resolvedTool.name,
      description: resolvedTool.description,
      ...(availableActions.length > 0 ? { availableActions } : {}),
      inputSchema: filteredInputSchema,
      ...(filteredOutputSchema ? { outputSchema: filteredOutputSchema } : {}),
    };

    const header = requestedAction
      ? `Callable schema for ${resolvedTool.id} action="${requestedAction}"`
      : `Callable schema for ${resolvedTool.id}`;
    return this.createSuccessResult(result, this.buildActionSchemaPreviewMessage(header, result));
  }

  private resolveToolByName(tools: ProviderTool[], rawToolName: string): ProviderTool | undefined {
    const normalizedToolName = rawToolName.trim().toLowerCase();
    const normalizedCandidates = new Set<string>([normalizedToolName]);
    if (normalizedToolName.startsWith('mcp__') && normalizedToolName.includes('__')) {
      const suffix = normalizedToolName
        .split('__')
        .map(segment => segment.trim())
        .filter(Boolean)
        .pop();
      if (suffix) {
        normalizedCandidates.add(suffix);
      }
    }
    return tools.find(tool => {
      const candidates = [tool.id, tool.name, tool.displayName];
      return candidates.some(
        candidate =>
          typeof candidate === 'string' && normalizedCandidates.has(candidate.trim().toLowerCase())
      );
    });
  }

  private extractSchemaActions(schema: ExtendedJSONSchema | undefined): string[] {
    if (!schema || typeof schema !== 'object') {
      return [];
    }

    const values = new Set<string>();
    const visit = (node: unknown): void => {
      if (!node || typeof node !== 'object') {
        return;
      }

      const record = node as Record<string, unknown>;
      const properties =
        record.properties && typeof record.properties === 'object'
          ? (record.properties as Record<string, unknown>)
          : undefined;
      const actionProperty =
        properties?.action && typeof properties.action === 'object'
          ? (properties.action as Record<string, unknown>)
          : undefined;

      if (typeof actionProperty?.const === 'string') {
        values.add(actionProperty.const.trim().toLowerCase());
      }
      if (Array.isArray(actionProperty?.enum)) {
        for (const candidate of actionProperty.enum) {
          if (typeof candidate === 'string' && candidate.trim().length > 0) {
            values.add(candidate.trim().toLowerCase());
          }
        }
      }

      for (const key of ['oneOf', 'anyOf', 'allOf'] as const) {
        const variants = record[key];
        if (!Array.isArray(variants)) {
          continue;
        }
        for (const variant of variants) {
          visit(variant);
        }
      }
    };

    visit(schema);
    return Array.from(values);
  }

  private compactFilteredActionSchema(
    schema: ExtendedJSONSchema | undefined
  ): ExtendedJSONSchema | undefined {
    if (!schema || typeof schema !== 'object') {
      return schema;
    }

    const clone = JSON.parse(JSON.stringify(schema)) as Record<string, unknown>;
    return this.compactFilteredActionSchemaNode(clone) as ExtendedJSONSchema;
  }

  private compactFilteredActionSchemaNode(node: unknown): unknown {
    if (Array.isArray(node)) {
      return node
        .map(child => this.compactFilteredActionSchemaNode(child))
        .filter(child => child !== undefined);
    }
    if (!node || typeof node !== 'object') {
      return node;
    }

    const clone = node as Record<string, unknown>;

    for (const key of ['oneOf', 'anyOf', 'allOf'] as const) {
      const variants = clone[key];
      if (!Array.isArray(variants)) {
        continue;
      }
      const compactedVariants = variants
        .map(variant => this.compactFilteredActionSchemaNode(variant))
        .filter(variant => variant !== undefined && !this.isEmptyFilteredActionVariant(variant));
      if (compactedVariants.length > 0) {
        clone[key] = compactedVariants;
      } else {
        delete clone[key];
      }
    }

    const properties =
      clone.properties && typeof clone.properties === 'object'
        ? (clone.properties as Record<string, unknown>)
        : undefined;
    if (properties) {
      for (const [propertyName, propertySchema] of Object.entries(properties)) {
        const compactedProperty = this.compactFilteredActionSchemaNode(propertySchema);
        if (compactedProperty === undefined) {
          delete properties[propertyName];
        } else {
          properties[propertyName] = compactedProperty;
        }
      }

      const actionScopedPropertyNames = this.collectActionScopedPropertyNames(clone);
      if (actionScopedPropertyNames) {
        for (const propertyName of Object.keys(properties)) {
          if (!actionScopedPropertyNames.has(propertyName)) {
            delete properties[propertyName];
          }
        }
        if (Array.isArray(clone.required)) {
          clone.required = clone.required.filter(
            propertyName =>
              typeof propertyName === 'string' && actionScopedPropertyNames.has(propertyName)
          );
        }
      }
    }

    return clone;
  }

  private collectActionScopedPropertyNames(node: Record<string, unknown>): Set<string> | null {
    const branchPropertyNames = new Set<string>();
    let sawActionBranch = false;

    for (const key of ['oneOf', 'anyOf', 'allOf'] as const) {
      const variants = node[key];
      if (!Array.isArray(variants)) {
        continue;
      }
      for (const variant of variants) {
        if (!variant || typeof variant !== 'object') {
          continue;
        }
        const variantRecord = variant as Record<string, unknown>;
        if (!this.variantDeclaresAction(variantRecord)) {
          continue;
        }
        sawActionBranch = true;
        const variantProperties =
          variantRecord.properties && typeof variantRecord.properties === 'object'
            ? (variantRecord.properties as Record<string, unknown>)
            : undefined;
        if (!variantProperties) {
          continue;
        }
        for (const propertyName of Object.keys(variantProperties)) {
          branchPropertyNames.add(propertyName);
        }
      }
    }

    if (!sawActionBranch) {
      return null;
    }

    branchPropertyNames.add('action');
    return branchPropertyNames;
  }

  private variantDeclaresAction(variant: Record<string, unknown>): boolean {
    const properties =
      variant.properties && typeof variant.properties === 'object'
        ? (variant.properties as Record<string, unknown>)
        : undefined;
    const actionProperty =
      properties?.action && typeof properties.action === 'object'
        ? (properties.action as Record<string, unknown>)
        : undefined;

    if (typeof actionProperty?.const === 'string') {
      return actionProperty.const.trim().length > 0;
    }
    if (Array.isArray(actionProperty?.enum)) {
      return actionProperty.enum.some(
        candidate => typeof candidate === 'string' && candidate.trim().length > 0
      );
    }
    return false;
  }

  private isEmptyFilteredActionVariant(variant: unknown): boolean {
    if (!variant || typeof variant !== 'object') {
      return false;
    }

    const properties =
      (variant as { properties?: unknown }).properties &&
      typeof (variant as { properties?: unknown }).properties === 'object'
        ? ((variant as { properties: Record<string, unknown> }).properties as Record<
            string,
            unknown
          >)
        : null;
    const actionProperty =
      properties?.action && typeof properties.action === 'object'
        ? (properties.action as Record<string, unknown>)
        : null;

    return Array.isArray(actionProperty?.enum) && actionProperty.enum.length === 0;
  }

  private buildActionSchemaPreviewMessage(
    header: string,
    result: {
      toolName: string;
      toolAction?: string;
      availableActions?: string[];
      inputSchema?: ExtendedJSONSchema;
      outputSchema?: ExtendedJSONSchema;
    }
  ): string {
    const preview = {
      toolName: result.toolName,
      ...(result.toolAction ? { toolAction: result.toolAction } : {}),
      ...(Array.isArray(result.availableActions)
        ? { availableActions: result.availableActions }
        : {}),
      inputSchema: result.inputSchema,
      ...(result.outputSchema ? { outputSchema: result.outputSchema } : {}),
    };

    return `${header}:\n\n${JSON.stringify(preview, null, 2)}`;
  }

  private toProviderTool(tool: BaseTool): ProviderTool {
    const spec = getToolSchema(tool.id);
    const inputSchema = this.ensureObjectSchema(
      (spec?.inputSchema as ExtendedJSONSchema | undefined) ?? tool.inputSchema
    );
    const outputSchema = spec?.outputSchema
      ? this.ensureObjectSchema(spec.outputSchema as ExtendedJSONSchema)
      : tool.outputSchema
        ? this.ensureObjectSchema(tool.outputSchema)
        : undefined;

    const { providerType, providerName } = deriveProviderMetadata(tool.id);
    const description = spec?.description || tool.description || '';
    const shortDescription =
      description
        .split(/\r?\n/g)
        .map(line => line.trim())
        .filter(Boolean)[0] || '';

    return {
      id: tool.id,
      name: tool.name,
      displayName: spec?.displayName || tool.displayName,
      description,
      shortDescription,
      categories: (tool as any).categories || ['System'],
      providerId: providerType,
      providerType,
      providerName,
      requiresAuth: false,
      isReadOnly: spec?.isReadOnly,
      ...(Array.isArray((tool as any).sampleUtterances)
        ? { sampleUtterances: (tool as any).sampleUtterances }
        : {}),
      inputSchema,
      outputSchema,
    } as any;
  }

  private schemaTool(toolId: string): ProviderTool {
    const spec = getToolSchema(toolId);
    const { providerType, providerName } = deriveProviderMetadata(toolId);
    const description = spec?.description || '';
    const shortDescription =
      description
        .split(/\r?\n/g)
        .map(line => line.trim())
        .filter(Boolean)[0] || '';

    return {
      id: toolId,
      name: toolId,
      displayName: spec?.displayName || toolId,
      description,
      shortDescription,
      categories: spec?.categories || ['System'],
      providerId: providerType,
      providerType,
      providerName,
      requiresAuth: false,
      isReadOnly: spec?.isReadOnly,
      inputSchema: this.ensureObjectSchema(spec?.inputSchema as ExtendedJSONSchema | undefined),
      outputSchema: spec?.outputSchema
        ? this.ensureObjectSchema(spec.outputSchema as ExtendedJSONSchema)
        : undefined,
    };
  }

  private formatMemoriesForPrompt(memories: string | null): string {
    if (!memories || memories.trim().length === 0) {
      return '- None stored.';
    }

    const trimmed = memories.trim();
    const MAX_SECTION_LENGTH = 4000;
    if (trimmed.length <= MAX_SECTION_LENGTH) {
      return trimmed;
    }

    const truncated = trimmed.slice(0, MAX_SECTION_LENGTH);
    return `${truncated}\n\n(Truncated â€” use \`p1_system\` with action \`respond_to_user\` to rewrite or read the full memory.)`;
  }

  private ensureObjectSchema(schema?: ExtendedJSONSchema): ExtendedJSONSchema & {
    type: 'object';
    properties?: Record<string, unknown>;
    required?: string[];
  } {
    const normalized: ExtendedJSONSchema = schema ? { ...schema } : {};

    if (normalized.type !== 'object') {
      normalized.type = 'object';
    }

    if (!normalized.properties || typeof normalized.properties !== 'object') {
      normalized.properties = {};
    }

    return normalized as ExtendedJSONSchema & {
      type: 'object';
      properties?: Record<string, unknown>;
      required?: string[];
    };
  }

  private handleComputerMetrics(): CallToolResult {
    try {
      const snapshot = this.computerMetricsService.getMetrics();
      const result: ComputerMetricsToolResult = {
        action: 'computer_metrics',
        success: true,
        ...snapshot,
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        _meta: { result },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      return {
        content: [{ type: 'text', text: `Failed to collect computer metrics: ${message}` }],
        isError: true,
      };
    }
  }

  private handleListDeepLinks(): CallToolResult {
    const patterns = listSystemDeepLinkPatterns();
    const payload = {
      action: 'list_deep_links',
      success: true,
      count: patterns.length,
      patterns,
      disallowsCreatingNewChat: true,
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
      isError: false,
      _meta: payload,
    };
  }

  private async handleOpenDeepLink(args: Record<string, any>): Promise<CallToolResult> {
    const patternIdCandidate = args?.patternId ?? args?.pattern_id ?? args?.id;
    if (!isSystemDeepLinkPatternId(patternIdCandidate)) {
      return {
        content: [
          {
            type: 'text',
            text: 'open_deep_link requires a valid patternId. Use list_deep_links to inspect allowed patterns.',
          },
        ],
        isError: true,
      };
    }

    const nestedParams =
      args?.params && typeof args.params === 'object' && !Array.isArray(args.params)
        ? ({ ...(args.params as Record<string, unknown>) } as Record<string, unknown>)
        : {};
    const mergedParams: Record<string, unknown> = { ...nestedParams };
    for (const [key, value] of Object.entries(args ?? {})) {
      if (
        key === 'action' ||
        key === 'patternId' ||
        key === 'pattern_id' ||
        key === 'id' ||
        key === 'params'
      ) {
        continue;
      }
      if (!(key in mergedParams)) {
        mergedParams[key] = value;
      }
    }

    let built: SystemDeepLinkBuildResult;
    try {
      built = buildSystemDeepLink({
        patternId: patternIdCandidate,
        params: mergedParams,
        scheme: AGLIT_DEEP_LINK_SCHEME,
      });
    } catch (error) {
      return {
        content: [
          {
            type: 'text',
            text: `Failed to build deep link for pattern '${patternIdCandidate}': ${
              error instanceof Error ? error.message : String(error)
            }`,
          },
        ],
        isError: true,
      };
    }

    const primaryOpen = await this.desktopService.openUrl(built.url);
    const openedUrl = built.url;
    const openError = primaryOpen.error;
    const opened = primaryOpen.success === true;
    const payload = {
      action: 'open_deep_link',
      success: opened,
      patternId: patternIdCandidate,
      url: openedUrl,
      opened,
      normalizedParams: built.normalizedParams,
      scheme: AGLIT_DEEP_LINK_SCHEME,
      disallowsCreatingNewChat: true,
      ...(openError ? { error: openError } : {}),
    };

    if (!opened) {
      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        isError: true,
        _meta: payload,
      };
    }

    return {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
      isError: false,
      _meta: payload,
    };
  }

  /**
   * Handle get_config action for p1_chat
   */
  private async handleGetConfig(
    args: Extract<P1ChatInput, { action: 'get_config' }>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = args.agent_id || context?.agentId;
    if (!agentId) {
      return {
        content: [{ type: 'text', text: 'agent_id is required to get chat configuration.' }],
        isError: true,
      };
    }

    try {
      const config = await this.remoteAccessService.getChatConfig(agentId);
      let scenarios: unknown[] = [];
      try {
        const agentConfig = await this.agentService.getAgent(agentId);
        const configuredScenarios = (agentConfig as { scenarios?: unknown } | null)?.scenarios;
        if (Array.isArray(configuredScenarios)) {
          scenarios = configuredScenarios;
        }
      } catch (scenarioError) {
        console.warn(
          '[p1_chat:get_config] Failed to load agent scenarios:',
          scenarioError instanceof Error ? scenarioError.message : scenarioError
        );
      }
      console.log('[p1_chat:get_config] Raw config:', {
        agentId,
        defaultVoiceMode: config.defaultVoiceMode,
        typeof: typeof config.defaultVoiceMode,
        scenarios: scenarios.length,
      });
      const preferences = config.preferences || {
        showBrowserStream: true,
        showTerminalStream: true,
        hideToolUse: false,
      };
      const normalized = {
        action: 'get_config' as const,
        success: true,
        agentId,
        scenarios,
        preferences: {
          showBrowserStream: preferences.showBrowserStream !== false,
          showTerminalStream: preferences.showTerminalStream !== false,
          hideToolUse: preferences.hideToolUse === true,
        },
        requireApiKey: config.requireApiKey !== false,
        authMode: config.authMode === 'email' ? 'email' : 'api_key',
        allowedEmailPatterns: Array.isArray(config.allowedEmailPatterns)
          ? config.allowedEmailPatterns
          : [],
        updatedAt: config.updatedAt,
        ...(config.initialMessage && { initialMessage: config.initialMessage }),
        ...(config.customThemeCss && { customThemeCss: config.customThemeCss }),
        ...(typeof config.remotePublicChatEnabled === 'boolean' && {
          remotePublicChatEnabled: config.remotePublicChatEnabled,
        }),
        ...(config.remotePublicChatUrl && { remotePublicChatUrl: config.remotePublicChatUrl }),
        ...(typeof config.defaultVoiceMode === 'boolean' && {
          defaultVoiceMode: config.defaultVoiceMode,
        }),
      };
      console.log('[p1_chat:get_config] Normalized result:', {
        agentId,
        defaultVoiceMode: normalized.defaultVoiceMode,
        scenarios: scenarios.length,
      });
      return {
        content: [{ type: 'text', text: JSON.stringify(normalized, null, 2) }],
        isError: false,
        _meta: normalized,
      };
    } catch (error) {
      return {
        content: [
          {
            type: 'text',
            text: error instanceof Error ? error.message : 'Failed to get chat configuration.',
          },
        ],
        isError: true,
      };
    }
  }

  /**
   * Handle update_config action for p1_chat
   */
  private async handleUpdateConfig(
    args: Extract<P1ChatInput, { action: 'update_config' }>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const agentId = args.agent_id || context?.agentId;
    if (!agentId) {
      return {
        content: [{ type: 'text', text: 'agent_id is required to update chat configuration.' }],
        isError: true,
      };
    }

    const updates: {
      preferences?: {
        showBrowserStream?: boolean;
        showTerminalStream?: boolean;
        hideToolUse?: boolean;
      };
      requireApiKey?: boolean;
      authMode?: 'api_key' | 'email';
      allowedEmailPatterns?: string[];
      initialMessage?: string;
      customThemeCss?: string;
      defaultVoiceMode?: boolean;
    } = {};

    const prefs = args.preferences;
    if (prefs && typeof prefs === 'object') {
      const prefUpdates: Record<string, boolean> = {};
      if (typeof prefs.showBrowserStream === 'boolean')
        prefUpdates.showBrowserStream = prefs.showBrowserStream;
      if (typeof prefs.showTerminalStream === 'boolean')
        prefUpdates.showTerminalStream = prefs.showTerminalStream;
      if (typeof prefs.hideToolUse === 'boolean') prefUpdates.hideToolUse = prefs.hideToolUse;
      if (Object.keys(prefUpdates).length > 0) updates.preferences = prefUpdates;
    }

    if (typeof args.require_api_key === 'boolean') {
      updates.requireApiKey = args.require_api_key;
    }
    if (args.auth_mode === 'api_key' || args.auth_mode === 'email') {
      updates.authMode = args.auth_mode;
    }
    if (Array.isArray(args.allowed_email_patterns)) {
      updates.allowedEmailPatterns = args.allowed_email_patterns;
    }
    if (typeof args.custom_theme_css === 'string') {
      updates.customThemeCss = args.custom_theme_css;
    }
    if (typeof args.initial_message === 'string') {
      updates.initialMessage = args.initial_message;
    }
    if (typeof args.default_voice_mode === 'boolean') {
      updates.defaultVoiceMode = args.default_voice_mode;
    }

    if (Object.keys(updates).length === 0) {
      return {
        content: [
          {
            type: 'text',
            text: 'No updates provided. Supply preferences, require_api_key/auth_mode, allowed_email_patterns, custom_theme_css, initial_message, or default_voice_mode.',
          },
        ],
        isError: true,
      };
    }

    try {
      const config = await this.remoteAccessService.updateChatSettings(agentId, updates);
      const preferences = config.preferences || {
        showBrowserStream: true,
        showTerminalStream: true,
        hideToolUse: false,
      };
      const normalized = {
        action: 'update_config' as const,
        success: true,
        agentId,
        preferences: {
          showBrowserStream: preferences.showBrowserStream !== false,
          showTerminalStream: preferences.showTerminalStream !== false,
          hideToolUse: preferences.hideToolUse === true,
        },
        requireApiKey: config.requireApiKey !== false,
        authMode: config.authMode === 'email' ? 'email' : 'api_key',
        allowedEmailPatterns: Array.isArray(config.allowedEmailPatterns)
          ? config.allowedEmailPatterns
          : [],
        updatedAt: config.updatedAt,
        ...(typeof config.defaultVoiceMode === 'boolean' && {
          defaultVoiceMode: config.defaultVoiceMode,
        }),
      };
      return {
        content: [{ type: 'text', text: `Updated chat configuration for agent ${agentId}.` }],
        isError: false,
        _meta: normalized,
      };
    } catch (error) {
      return {
        content: [
          {
            type: 'text',
            text: error instanceof Error ? error.message : 'Failed to update chat configuration.',
          },
        ],
        isError: true,
      };
    }
  }

  /**
   * Emit todos_updated event to notify UI of changes
   */
  private async emitTodosUpdated(agentId?: string, sessionId?: string): Promise<void> {
    if (!agentId || !sessionId) return;

    try {
      const todos = await this.sessionTodoService.list(agentId, sessionId);
      const summary = await this.sessionTodoService.getSummary(agentId, sessionId);

      emitEventToSession(sessionId, {
        type: 'todos_updated',
        data: {
          todos,
          summary,
        },
      });
    } catch (error) {
      console.warn('âš ï¸ [SystemTools] Failed to emit todos_updated event:', error);
    }
  }

  private async fetchWindows(): Promise<DesktopWindow[]> {
    if (!this.desktopService) {
      return [];
    }

    if (this.windowsRefreshPromise) {
      return this.windowsRefreshPromise;
    }

    this.windowsRefreshPromise = this.desktopService
      .getWindows()
      .catch(error => {
        console.warn('âš ï¸ [SystemTools] Failed to get windows:', error);
        return [];
      })
      .then(windows => {
        this.cachedWindows = windows;
        this.cachedWindowsAt = Date.now();
        return windows;
      })
      .finally(() => {
        this.windowsRefreshPromise = null;
      });

    return this.windowsRefreshPromise;
  }

  private async getFilteredOpenApps(agentId: string): Promise<OpenAppInfo[]> {
    if (!agentId || !this.desktopService || !this.desktopAppProfileService) {
      return [];
    }

    try {
      const agent = await this.agentService.getAgent(agentId).catch(() => null);
      const profileId = agent?.securityConfig?.desktopAppProfileId;
      const allowedAppIds = await this.desktopAppProfileService.getAllowedAppIds(profileId);

      if (!allowedAppIds || allowedAppIds.length === 0) {
        return [];
      }

      const hasWildcard = allowedAppIds.some(id => id === '*');
      const now = Date.now();
      let windows: DesktopWindow[] = [];

      if (this.cachedWindows && now - this.cachedWindowsAt < this.OPEN_APPS_CACHE_TTL_MS) {
        windows = this.cachedWindows;
      } else if (this.cachedWindows) {
        windows = this.cachedWindows;
        void this.fetchWindows();
      } else {
        windows = await this.fetchWindows();
      }

      if (!windows || windows.length === 0) {
        return [];
      }

      const filteredApps: OpenAppInfo[] = [];
      for (const win of windows) {
        const appId = win.appId;
        if (!appId) {
          continue;
        }

        const normalizedAppId = appId.toLowerCase();
        const isAllowed =
          hasWildcard || allowedAppIds.some(allowed => allowed.toLowerCase() === normalizedAppId);
        if (!isAllowed) {
          continue;
        }

        filteredApps.push({
          appId,
          appName: win.ownerName || appId,
          windowId: win.id,
          windowTitle: win.title,
          zOrderIndex: win.zOrderIndex,
        });
      }

      // Sort by z-order (frontmost first) and return top 10 so the agent
      // knows which windows the user is currently looking at.
      filteredApps.sort((a, b) => (a.zOrderIndex ?? Infinity) - (b.zOrderIndex ?? Infinity));
      return filteredApps.slice(0, 10);
    } catch (error) {
      console.warn('âš ï¸ [SystemTools] Failed to get filtered open apps:', error);
      return [];
    }
  }

  private async getOpenAppsSnapshot(agentId: string, timeoutMs: number): Promise<OpenAppInfo[]> {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return this.getFilteredOpenApps(agentId);
    }

    let timedOut = false;
    const timeoutPromise = new Promise<OpenAppInfo[]>(resolve => {
      setTimeout(() => {
        timedOut = true;
        resolve([]);
      }, timeoutMs);
    });

    const apps = await Promise.race([this.getFilteredOpenApps(agentId), timeoutPromise]);
    if (timedOut) {
      console.log(`â±ï¸ [SystemTools] Open apps timed out after ${timeoutMs}ms for ${agentId}`);
    }
    return apps;
  }

  private async finalizeTask(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    try {
      const targetAgentId = (context?.agentId || 'unknown').toString();
      const sessionId = context?.sessionId?.toString();
      const sessionTodos =
        sessionId && targetAgentId !== 'unknown'
          ? await this.sessionTodoService.list(targetAgentId, sessionId).catch(error => {
              console.warn(
                '[SystemTools] Failed to inspect todos for response proof policy:',
                error
              );
              return [];
            })
          : [];
      // Queued follow-up messages share the same persistence file as tracked todos, but they are
      // delivery state rather than completion work. Requiring visual proof for a plain reply can
      // strand the session after the model has already produced its answer.
      const requiresCompletionProof = sessionTodos.some(item => item.type === 'todo');
      const explicitProof =
        args.proof && typeof args.proof === 'object' && !Array.isArray(args.proof)
          ? (args.proof as Record<string, unknown>)
          : null;
      const explicitProofAssetUri =
        (typeof explicitProof?.assetUri === 'string' ? explicitProof.assetUri.trim() : '') ||
        (typeof explicitProof?.imageAssetUri === 'string'
          ? explicitProof.imageAssetUri.trim()
          : '');
      const explicitProofMimeType =
        typeof explicitProof?.mimeType === 'string' ? explicitProof.mimeType.trim() : '';
      const explicitProofThumbnailAssetUri =
        typeof explicitProof?.thumbnailAssetUri === 'string'
          ? explicitProof.thumbnailAssetUri.trim()
          : '';
      if (requiresCompletionProof && !explicitProofAssetUri) {
        return this.createErrorResult(
          'respond_to_user requires proof.assetUri because this session contains tracked todos.'
        );
      }
      if (explicitProofAssetUri && !explicitProofAssetUri.startsWith('/session-assets/')) {
        return this.createErrorResult(
          'proof.assetUri must be an agent/session-scoped /session-assets/... media URI.'
        );
      }
      if (
        explicitProofThumbnailAssetUri &&
        !explicitProofThumbnailAssetUri.startsWith('/session-assets/')
      ) {
        return this.createErrorResult(
          'proof.thumbnailAssetUri must be an agent/session-scoped /session-assets/... image URI.'
        );
      }
      const requestedProofBoundingBox = explicitProof?.boundingBox;
      const proofBoundingBox = normalizeProofBoundingBox(requestedProofBoundingBox);
      if (requestedProofBoundingBox !== undefined && !proofBoundingBox) {
        return this.createErrorResult(
          'proofBoundingBox must contain normalized x, y, width, and height values within 0..1, define a positive area, and remain inside the source image.'
        );
      }
      if (sessionId && wasSessionFinalized(sessionId)) {
        if (targetAgentId !== 'unknown') {
          const { sessionPath } = this.ensureSessionPaths(targetAgentId, sessionId);
          const sessionConfig = readSessionConfig(sessionPath);
          const awaitingUserMessage =
            sessionConfig?.awaitingUserMessage === true ||
            sessionConfig?.hiddenUntilUserMessage === true;
          if (awaitingUserMessage) {
            console.log(
              `âš ï¸ [SystemTools] respond_to_user ignored for prewarm session awaiting user message: ${sessionId}`
            );
            return this.createErrorResult(
              'Previous message already responded to. This session is awaiting a new user message. Only call respond_to_user after handling the next user input.'
            );
          }
        }
        console.log(
          `âš ï¸ [SystemTools] respond_to_user ignored for already finalized message in session ${sessionId}`
        );
        return this.createErrorResult(
          'Previous message already responded to. Do not call respond_to_user again for the same turn. If the user sends a new follow-up message, respond to it normally and then call respond_to_user once when done.'
        );
      }

      const {
        finalMessage,
        feedback,
        summary,
        overallScore,
        subscores,
        memories: memoriesInput,
        globalMemoryUpdates: camelGlobalMemoryUpdatesInput,
        global_memory_updates: legacyGlobalMemoryUpdatesInput,
        appSpecificMemories: appSpecificMemoriesInput,
        websiteSpecificMemories: websiteSpecificMemoriesInput,
        followUpSuggestions: camelFollowUpInput,
        follow_up_suggestions: legacyFollowUpInput,
        attachments: attachmentsInput,
        bugs: bugsInput,
        suggestedExamplePhrases: suggestedExamplePhrasesInput,
        suggestedIntroductionPhrase: suggestedIntroductionPhraseInput,
      } = args;

      // Guard against stale finalization: if the user sent a follow-up while tools were
      // running, force the agent to handle that new message before finalizing.
      if (sessionId) {
        try {
          const pendingService = container.resolve(PendingUserMessageService);
          const pendingMessages = pendingService.consumeAll(sessionId);
          if (pendingMessages.length > 0) {
            const pendingMessageText = pendingMessages.join('\n\n').trim();
            console.log(
              `⏸️ [SystemTools] Blocking respond_to_user for ${sessionId}: pending follow-up (${pendingMessages.length})`
            );
            return {
              content: [
                {
                  type: 'text',
                  text: [
                    '[SYSTEM HINT] Use p1_system with action="speak" to acknowledge the user\'s follow-up before any other tool or extended reasoning. Keep the acknowledgment to one short sentence. After the speak action completes, continue the work so subsequent reasoning starts in a new thought card.',
                    '',
                    '[INSTRUCTIONS] User follow-up arrived before finalization. Stop the previous wrap-up and handle this new message first.',
                    'Acknowledge it with the speak action, then follow the latest direction.',
                    '',
                    `[USER MESSAGE] ${pendingMessageText}`,
                  ].join('\n'),
                },
              ],
              isError: true,
              _meta: {
                x_aglit_user_msg: pendingMessageText,
              },
            };
          }
        } catch (pendingError) {
          console.warn(
            '⚠️ [SystemTools] Failed to check pending follow-up messages before respond_to_user:',
            pendingError
          );
        }
      }
      const followUpInput = camelFollowUpInput ?? (legacyFollowUpInput as unknown);
      const bugNormalization = sanitizeBugReports(bugsInput, { required: false });
      if (bugNormalization.error) {
        return {
          content: [
            {
              type: 'text',
              text: bugNormalization.error,
            },
          ],
          isError: true,
        };
      }
      const bugs: SessionBugReport[] | undefined = bugNormalization.bugs;
      // subscores is optional - use directly if provided as object, otherwise empty
      const resolvedSubscores =
        subscores && typeof subscores === 'object' && !Array.isArray(subscores)
          ? (subscores as Record<string, unknown>)
          : null;

      // Check if all todos are resolved before allowing finalization
      if (context?.agentId && context?.sessionId) {
        const todoCheck = await this.sessionTodoService.checkCanFinalize(
          context.agentId,
          context.sessionId
        );

        if (!todoCheck.canFinalize) {
          const unresolvedItems = Array.isArray(todoCheck.summary?.unresolvedItems)
            ? todoCheck.summary.unresolvedItems
            : [];
          const hasStaleAllPendingState =
            unresolvedItems.length > 0 && unresolvedItems.every(item => item.status === 'pending');
          const clarificationHint = hasStaleAllPendingState
            ? 'Todo state is stale: every unresolved item is still pending. Call p1_todo view and complete each evidence-backed item with completionSummary and its exact imageAssetUri before respond_to_user; leave unfinished items pending. If an unfinished item is blocked on genuinely unavailable user input, call p1_system action="request_clarification" instead of cancelling it.'
            : 'Hint: complete or cancel the remaining todos first. If blocked on genuinely unavailable user input, call p1_system action="request_clarification" instead of respond_to_user.';
          let deferredToolHint: string | null = null;
          try {
            const { sessionPath } = this.ensureSessionPaths(context.agentId, context.sessionId);
            deferredToolHint = buildDeferredToolExecutionRecoveryHint(
              await findDeferredToolExecutionHints(sessionPath)
            );
          } catch (error) {
            console.warn(
              '⚠️ [SystemTools] Failed to inspect deferred tool executions before respond_to_user:',
              error
            );
          }
          return {
            content: [
              {
                type: 'text',
                text: [
                  todoCheck.unresolvedMessage ||
                    todoCheck.error ||
                    'Cannot respond: unresolved todos remain.',
                  deferredToolHint,
                  clarificationHint,
                ]
                  .filter(Boolean)
                  .join('\n\n'),
              },
            ],
            isError: true,
          };
        }
      }

      let resolvedFinalMessage =
        typeof finalMessage === 'string' ? finalMessage.trim() : String(finalMessage ?? '').trim();
      if (context?.agentId && context?.sessionId && resolvedFinalMessage.length > 0) {
        const promotedFinalMessage = this.maybePromoteThoughtToFinalMessage(
          context.agentId,
          context.sessionId,
          resolvedFinalMessage
        );
        if (promotedFinalMessage) {
          resolvedFinalMessage = promotedFinalMessage;
        }
      }

      // Validate required fields
      if (!resolvedFinalMessage || resolvedFinalMessage.trim().length === 0) {
        return {
          content: [
            {
              type: 'text',
              text: 'finalMessage is required when responding to the user. Provide a well-formatted message to display to the user.',
            },
          ],
          isError: true,
        };
      }

      const normalizedAttachments = this.normalizeRespondToUserAttachments(
        attachmentsInput,
        context
      );
      if (normalizedAttachments.error) {
        return {
          content: [
            {
              type: 'text',
              text: normalizedAttachments.error,
            },
          ],
          isError: true,
        };
      }
      const attachmentVideoAssetUriForVerifier = normalizedAttachments.uiAttachments.find(
        attachment =>
          attachment.url?.startsWith('/session-assets/') &&
          (attachment.renderAs === 'video' ||
            attachment.mimeType?.toLowerCase().startsWith('video/') ||
            /\.(?:mp4|mov|m4v|webm)(?:$|[?#])/i.test(attachment.url))
      )?.url;

      const followUpSuggestions = this.sanitizeFollowUpSuggestions(followUpInput);
      const targetAgent = await this.agentService.getAgent(targetAgentId).catch(() => null);
      const globalMemoryUpdatesInput =
        camelGlobalMemoryUpdatesInput ?? (legacyGlobalMemoryUpdatesInput as unknown);
      const normalizedGlobalMemoryUpdates =
        this.normalizeGlobalMemoryUpdates(globalMemoryUpdatesInput);
      let resolvedGlobalMemoryText: string | undefined;

      if (targetAgentId !== 'unknown') {
        try {
          if (targetAgent?.memoryEnabled !== false) {
            if (normalizedGlobalMemoryUpdates.length > 0) {
              const globalMemoryResult = await applyAgentGlobalMemoryUpdates(
                targetAgentId,
                normalizedGlobalMemoryUpdates
              );
              resolvedGlobalMemoryText = globalMemoryResult.text ?? undefined;
            } else if (typeof memoriesInput === 'string') {
              const trimmedMemory = memoriesInput.trim();
              if (trimmedMemory.length > 0) {
                const existingMemory = await readAgentMemories(targetAgentId).catch(() => null);
                if ((existingMemory || '').trim() !== trimmedMemory) {
                  await writeAgentMemories(targetAgentId, trimmedMemory);
                }
                resolvedGlobalMemoryText = trimmedMemory;
              } else {
                resolvedGlobalMemoryText =
                  (await readAgentMemories(targetAgentId).catch(() => null)) ?? undefined;
              }
            } else {
              resolvedGlobalMemoryText =
                (await readAgentMemories(targetAgentId).catch(() => null)) ?? undefined;
            }
          }

          if (Array.isArray(appSpecificMemoriesInput) && appSpecificMemoriesInput.length > 0) {
            const normalizedAppUpdates = this.normalizeAppMemoryUpdates(appSpecificMemoriesInput);
            if (normalizedAppUpdates.length > 0) {
              await appMemoryService.applyAppMemoryUpdates(targetAgentId, normalizedAppUpdates);
            }
          }

          if (
            Array.isArray(websiteSpecificMemoriesInput) &&
            websiteSpecificMemoriesInput.length > 0
          ) {
            const normalizedWebsiteUpdates = this.normalizeWebsiteMemoryUpdates(
              websiteSpecificMemoriesInput
            );
            if (normalizedWebsiteUpdates.length > 0) {
              await websiteMemoryService.applyWebsiteMemoryUpdates(
                targetAgentId,
                normalizedWebsiteUpdates
              );
            }
          }
        } catch (memoryError) {
          const message =
            memoryError instanceof Error
              ? memoryError.message
              : String(memoryError ?? 'Unknown error');
          return {
            content: [{ type: 'text', text: `Failed to apply memory updates: ${message}` }],
            isError: true,
          };
        }
      }

      const showPrewarmTranscript = process.env.AGLIT_SHOW_PREWARM_TRANSCRIPT === '1';
      let hideFinalMessageInConversation = false;
      if (context?.sessionId && targetAgentId !== 'unknown') {
        try {
          const { sessionPath } = this.ensureSessionPaths(targetAgentId, context.sessionId);
          const configPath = path.join(sessionPath, 'session-config.json');
          if (fs.existsSync(configPath)) {
            const rawConfig = fs.readFileSync(configPath, 'utf-8');
            const parsedConfig = JSON.parse(rawConfig) as {
              hiddenUntilUserMessage?: boolean;
            };
            hideFinalMessageInConversation =
              parsedConfig.hiddenUntilUserMessage === true && !showPrewarmTranscript;
          }
        } catch (error) {
          console.warn(
            'âš ï¸ [SystemTools] Failed to read session config for respond_to_user:',
            error
          );
        }
      }

      if (!context?.sessionId || targetAgentId === 'unknown') {
        return this.createErrorResult('respond_to_user requires agent and session context.');
      }
      const agentSessionPath = this.ensureSessionPaths(
        targetAgentId,
        context.sessionId
      ).sessionPath;
      const resolvedProofMediaResult = explicitProofAssetUri
        ? await resolveProofMedia({
            agentId: targetAgentId,
            sessionId: context.sessionId,
            agentSessionPath,
            assetUri: explicitProofAssetUri,
            mimeType: explicitProofMimeType || undefined,
            thumbnailAssetUri: explicitProofThumbnailAssetUri || undefined,
            boundingBox: proofBoundingBox,
          })
        : {};
      const resolvedProofMedia = resolvedProofMediaResult.proof;
      const proofImageForRelays = resolvedProofMedia
        ? {
            path: resolvedProofMedia.thumbnailPath,
            url: resolvedProofMedia.thumbnailAssetUri,
          }
        : {};
      if (explicitProofAssetUri && !resolvedProofMedia) {
        return this.createErrorResult(
          resolvedProofMediaResult.error ||
            'The explicit proof media could not be validated. Use an exact /session-assets/... asset from this agent session.'
        );
      }
      if (
        resolvedProofMedia &&
        !normalizedAttachments.uiAttachments.some(
          attachment =>
            attachment.url === resolvedProofMedia.assetUri ||
            attachment.sessionAssetUri === resolvedProofMedia.assetUri
        )
      ) {
        const proofName =
          (typeof explicitProof?.caption === 'string' && explicitProof.caption.trim()) ||
          `Completion ${resolvedProofMedia.kind} proof`;
        const renderAs =
          resolvedProofMedia.kind === 'video' ||
          resolvedProofMedia.kind === 'audio' ||
          resolvedProofMedia.kind === 'image'
            ? resolvedProofMedia.kind
            : 'file';
        normalizedAttachments.uiAttachments.push({
          name: proofName,
          mimeType: resolvedProofMedia.mimeType,
          renderAs,
          url: resolvedProofMedia.assetUri,
          previewSessionAssetUri: resolvedProofMedia.thumbnailAssetUri,
          previewUrl: resolvedProofMedia.thumbnailAssetUri,
        });
        normalizedAttachments.emailAttachments.push({
          name: proofName,
          mimeType: resolvedProofMedia.mimeType,
          renderAs,
          localPath: resolvedProofMedia.assetPath,
          previewLocalPath: resolvedProofMedia.thumbnailPath,
        });
      }
      const proofVideoAssetUriForVerifier =
        resolvedProofMedia?.kind === 'video'
          ? resolvedProofMedia.assetUri
          : attachmentVideoAssetUriForVerifier;
      // A reply is not finalized until its visible assistant row is durable. Persist before
      // session_finalized or relay work so a terminal tool/process teardown cannot strand the
      // full finalMessage only inside the hidden tool-use record.
      if (context?.sessionId) {
        let persistedResponseTimestamp: string | null = null;
        {
          const { sessionPath } = this.ensureSessionPaths(targetAgentId, context.sessionId);

          // Check if the finalMessage is already in recent conversation (dedupe against thoughts)
          // This prevents duplicate TTS when Gemini outputs text and then calls respond_to_user with same content
          let skipLogging = false;
          try {
            const normalizedFinal = resolvedFinalMessage.trim().toLowerCase().replace(/\s+/g, ' ');
            const recentEntries = readRecentSessionTimelineEntries(sessionPath, { limit: 10 });
            for (const entry of recentEntries) {
              const entryMetadata =
                entry.metadata && typeof entry.metadata === 'object'
                  ? (entry.metadata as Record<string, unknown>)
                  : {};
              const isVisibleFinalMessage =
                entry.role === 'assistant' &&
                typeof entry.content === 'string' &&
                entry.hidden !== true &&
                entry.hidden_from_conversation !== true &&
                entry.hiddenFromConversation !== true &&
                entryMetadata.hiddenFromConversation !== true &&
                entryMetadata.hidden_from_conversation !== true &&
                entryMetadata.messageType === 'message';
              if (isVisibleFinalMessage) {
                const normalizedEntry = entry.content.trim().toLowerCase().replace(/\s+/g, ' ');
                const minLen = Math.min(normalizedFinal.length, normalizedEntry.length);
                if (minLen > 50) {
                  const finalStart = normalizedFinal.slice(0, minLen);
                  const entryStart = normalizedEntry.slice(0, minLen);
                  if (finalStart === entryStart) {
                    skipLogging = true;
                    console.log(
                      `ðŸ”„ [SystemTools] Skipping duplicate finalMessage (already in conversation as thought)`
                    );
                    break;
                  }
                }
              }
            }
          } catch {
            // Ignore read errors, proceed with logging
          }

          if (!skipLogging) {
            // For prewarm sessions, keep the greeting hidden in the session timeline
            // unless prewarm transcript logging is explicitly enabled.
            const responseLogEntry = {
              role: 'assistant',
              content: resolvedFinalMessage.trim(),
              timestamp: new Date().toISOString(),
              hiddenFromConversation: hideFinalMessageInConversation ? true : undefined,
              metadata: {
                messageType: 'message', // Final answer from respond_to_user tool (not a 'thought')
                source: 'respond_to_user',
                fromRespondToUserTool: true,
                completionKind: resolvedProofMedia ? 'task' : undefined,
                proof: proofImageForRelays.url
                  ? {
                      assetUri: resolvedProofMedia?.assetUri,
                      mimeType: resolvedProofMedia?.mimeType,
                      mediaType: resolvedProofMedia?.kind,
                      thumbnailAssetUri: proofImageForRelays.url,
                      imageAssetUri: proofImageForRelays.url,
                      sourceImageAssetUri:
                        resolvedProofMedia?.kind === 'image'
                          ? resolvedProofMedia.assetUri
                          : undefined,
                      caption:
                        typeof explicitProof?.caption === 'string'
                          ? explicitProof.caption.trim()
                          : undefined,
                      boundingBox: proofBoundingBox,
                    }
                  : undefined,
                followUpSuggestions:
                  followUpSuggestions.length > 0 ? followUpSuggestions : undefined,
                attachments:
                  normalizedAttachments.uiAttachments.length > 0
                    ? normalizedAttachments.uiAttachments
                    : undefined,
                bugs,
                ...(hideFinalMessageInConversation ? { hiddenFromConversation: true } : {}),
              },
            };
            try {
              appendSessionTimelineEntry(sessionPath, responseLogEntry);
              persistedResponseTimestamp = responseLogEntry.timestamp;
              console.log(`ðŸ“ [SystemTools] Persisted response message to session timeline`);
            } catch (error) {
              console.warn('âš ï¸ [SystemTools] Failed to persist response message:', error);
              return this.createErrorResult(
                'The final response could not be persisted. The session remains open for recovery.'
              );
            }
          }
        }

        if (persistedResponseTimestamp && !hideFinalMessageInConversation) {
          emitEventToSession(context.sessionId, {
            type: 'message_added',
            message: {
              role: 'assistant',
              content: resolvedFinalMessage.trim(),
              timestamp: persistedResponseTimestamp,
              messageType: 'message',
              metadata: {
                messageType: 'message',
                source: 'respond_to_user',
                fromRespondToUserTool: true,
                completionKind: resolvedProofMedia ? 'task' : undefined,
                proof: proofImageForRelays.url
                  ? {
                      assetUri: resolvedProofMedia?.assetUri,
                      mimeType: resolvedProofMedia?.mimeType,
                      mediaType: resolvedProofMedia?.kind,
                      thumbnailAssetUri: proofImageForRelays.url,
                      imageAssetUri: proofImageForRelays.url,
                      sourceImageAssetUri:
                        resolvedProofMedia?.kind === 'image'
                          ? resolvedProofMedia.assetUri
                          : undefined,
                      caption:
                        typeof explicitProof?.caption === 'string'
                          ? explicitProof.caption.trim()
                          : undefined,
                      boundingBox: proofBoundingBox,
                    }
                  : undefined,
                followUpSuggestions:
                  followUpSuggestions.length > 0 ? followUpSuggestions : undefined,
                attachments:
                  normalizedAttachments.uiAttachments.length > 0
                    ? normalizedAttachments.uiAttachments
                    : undefined,
                bugs,
              },
            },
          });
        }

        console.log(
          `ðŸ’¬ [SystemTools] Session ${context.sessionId} is waiting after response (${resolvedFinalMessage.length} chars)`
        );

        await this.runBoundedRespondToUserRelay('Slack', context.sessionId, () =>
          this.postSlackRelayMessage(context.sessionId, resolvedFinalMessage.trim())
        );
        const emailAttachments = proofImageForRelays.path
          ? this.buildEmailRelayAttachmentsWithProof(
              normalizedAttachments.emailAttachments,
              proofImageForRelays.path
            )
          : normalizedAttachments.emailAttachments;
        await this.runBoundedRespondToUserRelay('email', context.sessionId, () =>
          this.postEmailRelayMessage(context.sessionId, resolvedFinalMessage.trim(), {
            agentId: targetAgentId,
            attachments: emailAttachments,
            examplePhrases: targetAgent?.examplePhrases,
            followUpSuggestions,
          })
        );
        await this.runBoundedRespondToUserRelay('speech', context.sessionId, () =>
          this.maybeSpeakEmailRelayMessage(context.sessionId, resolvedFinalMessage.trim(), context)
        );
      }

      if (context?.sessionId) {
        const completedLinkedTask = await this.taskService
          .applyChatSessionTaskLifecycleEvent(
            context.sessionId,
            'respond_to_user',
            resolvedFinalMessage.trim()
          )
          .catch(error => {
            console.warn('[SystemTools] Failed to complete linked chat task:', error);
            return null;
          });
        await persistSessionTerminalState(context.sessionId, 'completed', {
          agentId: targetAgentId,
        });
        if (completedLinkedTask) {
          void this.verifyCompletedTask({
            task: completedLinkedTask,
            agentId: targetAgentId,
            sessionId: context.sessionId,
            proofImageAssetUri: proofImageForRelays.url,
            proofVideoAssetUri: proofVideoAssetUriForVerifier,
          }).catch(error => {
            console.warn('[SystemTools] Task proof verification failed to run:', error);
          });
          this.agentService.cancelActiveToolExecutions(
            context.sessionId,
            'Tool execution cancelled after the task completion handoff',
            context.id
          );
        }
      }

      if (context?.sessionId && targetAgentId !== 'unknown') {
        const { sessionPath } = this.ensureSessionPaths(targetAgentId, context.sessionId);
        await updateSessionAgentMode(sessionPath, { autoApproveTools: false });
        await updateSessionPrewarmState(sessionPath, {
          awaitingUserMessage: false,
          hiddenUntilUserMessage: false,
        });
        await updateSessionLearningState(sessionPath, {
          respondedAt: new Date().toISOString(),
        });
        setSessionAutoApproveTools(context.sessionId, false);
        console.log(
          `ðŸ›‘ [SystemTools] Autopilot disabled after respond_to_user for session ${context.sessionId}`
        );
      }

      let sessionConfigForNotifications: SessionConfigPayload | null = null;
      if (context?.sessionId && targetAgentId !== 'unknown') {
        try {
          const { sessionPath } = this.ensureSessionPaths(targetAgentId, context.sessionId);
          sessionConfigForNotifications = readSessionConfig(sessionPath);
        } catch (error) {
          console.warn('[SystemTools] Failed to read session config for notifications:', error);
        }
      }

      const isHiddenAgentId =
        targetAgentId === 'hidden' ||
        targetAgentId.startsWith('agent-learning-') ||
        targetAgentId.startsWith('agent-learning-session-') ||
        targetAgentId.startsWith('agent-learning-tool-fix-');
      const isHiddenSessionId =
        typeof context?.sessionId === 'string' &&
        context.sessionId.trim().toLowerCase() === 'hidden';
      const shouldSkipNotifications = Boolean(
        targetAgent?.hidden === true ||
        isHiddenAgentId ||
        isHiddenSessionId ||
        hideFinalMessageInConversation
      );
      const shouldSuppressFocusedAppNotifications =
        !shouldSkipNotifications && isDesktopAppFocused();
      if (shouldSuppressFocusedAppNotifications) {
        console.log(
          `[SystemTools] Suppressing the local desktop completion notification while the desktop app is focused: ${context?.sessionId ?? 'unknown'}`
        );
      }

      // Send push notification for session completion with the final message
      if (context?.sessionId && targetAgentId !== 'unknown' && !shouldSkipNotifications) {
        const agentName = targetAgent?.name || targetAgentId;
        // Look up the first user message for the notification title
        let initialUserMessage: string | undefined;
        try {
          const conversation = await this.chatHistoryService.getConversationById(
            context.sessionId,
            targetAgentId
          );
          const firstUserMsg = conversation?.messages?.find(m => m.role === 'user');
          if (firstUserMsg?.content) {
            initialUserMessage = firstUserMsg.content;
          }
        } catch (err) {
          console.warn('[SystemTools] Failed to look up initial user message:', err);
        }
        const linkedTask = await this.taskService
          .resolveTaskBySessionId(context.sessionId)
          .catch(() => null);
        // Scheduled and delegated task sessions may start from persisted task
        // context rather than a visible user turn. A linked task is sufficient
        // notification context; requiring a user message silently drops the
        // audited completion handoff for those runs.
        if (initialUserMessage || linkedTask) {
          const linkedTaskRecord = linkedTask as (typeof linkedTask & { ticketId?: string }) | null;
          const isRecurringTask = Array.isArray(linkedTask?.trigger)
            ? linkedTask.trigger.some(trigger => {
                const record = trigger as unknown as { type?: string; frequency?: string };
                return record.type === 'time' && record.frequency !== 'once';
              })
            : false;
          if (!shouldSuppressFocusedAppNotifications) {
            sendDesktopSessionCompletedNotification(
              agentName,
              resolvedFinalMessage.trim(),
              proofImageForRelays.path, // Use local path for desktop notification
              {
                taskName:
                  typeof linkedTask?.name === 'string'
                    ? linkedTask.name.trim() || undefined
                    : undefined,
                taskTicketId:
                  typeof linkedTaskRecord?.ticketId === 'string'
                    ? linkedTaskRecord.ticketId.trim() || undefined
                    : undefined,
                isRecurring: isRecurringTask,
              }
            );
          }
          void this.agentService.sendSessionCompletedPushNotification(
            targetAgentId,
            agentName,
            context.sessionId,
            resolvedFinalMessage.trim(),
            initialUserMessage || linkedTask?.name || resolvedFinalMessage.trim(),
            followUpSuggestions.length > 0 ? followUpSuggestions : undefined,
            proofImageForRelays.url // Use HTTP URL for iOS push notification
          );
        }
      }

      console.log('ðŸ“ [SYSTEM] Finalize message:', {
        sessionId: context?.sessionId,
        agentId: targetAgentId,
        summary,
        hasFeedback: !!feedback,
        hasOverallScore: typeof overallScore === 'number',
        hasSubscores: resolvedSubscores !== null,
        followUpSuggestionCount: followUpSuggestions.length,
        bugCount: Array.isArray(bugs) ? bugs.length : 0,
      });

      // Queue agent learning updates (shortcuts, phrases, scenarios) for async processing
      let suggestedPhrasesUpdated = false;
      if (
        !hideFinalMessageInConversation &&
        targetAgentId !== 'unknown' &&
        context?.sessionId &&
        this.agentLearningService &&
        !shouldSkipNotifications
      ) {
        let learningConfig: SessionConfigPayload | null = null;
        try {
          const sessionPath = path.join(
            PathManager.getUserDataPath(),
            'agents',
            targetAgentId,
            'sessions',
            context.sessionId
          );
          learningConfig = await readSessionConfig(sessionPath);
        } catch (error) {
          console.warn('[SystemTools] Failed to load session config for learning:', error);
        }
        let agentLearningEnabled = false;
        try {
          agentLearningEnabled = await this.systemSettingsService.isAgentLearningEnabled();
        } catch (error) {
          console.warn('[SystemTools] Failed to read agent learning setting:', error);
        }
        const shouldQueueLearning =
          agentLearningEnabled &&
          learningConfig?.userInitiated === true &&
          !learningConfig?.learningQueuedAt &&
          learningConfig?.hiddenUntilUserMessage !== true;
        if (shouldQueueLearning) {
          try {
            await this.agentLearningService.recordFinalizedSession({
              agentId: targetAgentId,
              sessionId: context.sessionId,
              summary: typeof summary === 'string' ? summary : undefined,
              finalMessage:
                typeof resolvedFinalMessage === 'string' ? resolvedFinalMessage.trim() : undefined,
              memories: resolvedGlobalMemoryText,
              feedback: typeof feedback === 'string' ? feedback : undefined,
              overallScore: overallScore ?? undefined,
              subscores: resolvedSubscores ?? undefined,
              followUpSuggestions: followUpSuggestions.length > 0 ? followUpSuggestions : undefined,
              bugs,
              suggestedExamplePhrases: Array.isArray(suggestedExamplePhrasesInput)
                ? suggestedExamplePhrasesInput
                : undefined,
              suggestedIntroductionPhrase:
                typeof suggestedIntroductionPhraseInput === 'string'
                  ? suggestedIntroductionPhraseInput.trim()
                  : undefined,
            });
            const sessionPath = path.join(
              PathManager.getUserDataPath(),
              'agents',
              targetAgentId,
              'sessions',
              context.sessionId
            );
            await updateSessionLearningState(sessionPath, {
              learningQueuedAt: new Date().toISOString(),
            });
            await updateSessionPendingLearningPayload(sessionPath, null);
            suggestedPhrasesUpdated = true;
          } catch (error) {
            console.warn('[SystemTools] Failed to enqueue agent learning:', error);
          }
        } else if (
          agentLearningEnabled &&
          (learningConfig?.hiddenUntilUserMessage === true ||
            learningConfig?.userInitiated !== true)
        ) {
          try {
            const sessionPath = path.join(
              PathManager.getUserDataPath(),
              'agents',
              targetAgentId,
              'sessions',
              context.sessionId
            );
            await updateSessionPendingLearningPayload(sessionPath, {
              summary: typeof summary === 'string' ? summary : undefined,
              finalMessage:
                typeof resolvedFinalMessage === 'string' ? resolvedFinalMessage.trim() : undefined,
              feedback: typeof feedback === 'string' ? feedback : undefined,
              overallScore: overallScore ?? undefined,
              subscores: resolvedSubscores ?? undefined,
              followUpSuggestions: followUpSuggestions.length > 0 ? followUpSuggestions : undefined,
              bugs,
              suggestedExamplePhrases: Array.isArray(suggestedExamplePhrasesInput)
                ? suggestedExamplePhrasesInput
                : undefined,
              suggestedIntroductionPhrase:
                typeof suggestedIntroductionPhraseInput === 'string'
                  ? suggestedIntroductionPhraseInput.trim()
                  : undefined,
            });
          } catch (error) {
            console.warn('[SystemTools] Failed to store pending learning payload:', error);
          }
        }
      }

      const responseResultMetadata = {
        toolName: 'p1_system',
        finalMessage: resolvedFinalMessage.trim(),
        proof: {
          assetUri: resolvedProofMedia?.assetUri,
          mimeType: resolvedProofMedia?.mimeType,
          mediaType: resolvedProofMedia?.kind,
          thumbnailAssetUri: proofImageForRelays.url,
          imageAssetUri: proofImageForRelays.url,
          sourceImageAssetUri:
            resolvedProofMedia?.kind === 'image' ? resolvedProofMedia.assetUri : undefined,
          caption:
            typeof explicitProof?.caption === 'string' ? explicitProof.caption.trim() : undefined,
          boundingBox: proofBoundingBox,
        },
        suggestedPhrasesUpdated,
        followUpSuggestions: followUpSuggestions.length > 0 ? followUpSuggestions : undefined,
        bugs,
      };
      // Relay/proof work above can await for seconds. Re-check at the actual handoff,
      // not just at entry, so a follow-up arriving during that work keeps this turn alive.
      const lateFollowUp = this.consumePendingHandoffInput(context?.sessionId);
      if (lateFollowUp) return lateFollowUp;
      // A completed response ends this provider turn. The next user message starts a new
      // invocation against the same persisted provider thread. Keeping respond_to_user blocked
      // on a synthetic "manual" approval left providers alive indefinitely, replayed completed
      // replies as action dialogs after restarts, and consumed quota without a user turn.
      return {
        content: [{ type: 'text', text: 'Response delivered to the user.' }],
        isError: false,
        _meta: {
          ...responseResultMetadata,
          action: 'respond_to_user',
        },
      };
    } catch (error) {
      return {
        content: [
          {
            type: 'text',
            text: `Failed to respond to user: ${error}`,
          },
        ],
        isError: true,
      };
    }
  }

  private maybePromoteThoughtToFinalMessage(
    agentId: string,
    sessionId: string,
    finalMessage: string
  ): string | null {
    const trimmedFinal = finalMessage.trim();
    if (!trimmedFinal) {
      return null;
    }
    if (trimmedFinal.length >= 200) {
      return null;
    }

    try {
      const { sessionPath } = this.ensureSessionPaths(agentId, sessionId);
      if (!hasSessionTimelineEntries(sessionPath)) {
        return null;
      }
      const recentEntries = readRecentSessionTimelineEntries(sessionPath, {
        limit: 20,
        newestFirst: true,
      });
      let candidate: string | null = null;

      for (const entry of recentEntries) {
        if (!entry || entry.role !== 'assistant' || typeof entry.content !== 'string') {
          continue;
        }
        const metadata =
          entry.metadata && typeof entry.metadata === 'object'
            ? (entry.metadata as Record<string, unknown>)
            : undefined;
        const messageType = metadata?.messageType;
        const isThought = messageType === 'thought' || entry.hidden === true;
        if (!isThought) {
          continue;
        }
        const content = entry.content.trim();
        if (!content) {
          continue;
        }
        if (
          content.includes('CRITICAL:') ||
          content.includes('Continue the conversation naturally') ||
          content.includes('[Session Recovery') ||
          content.includes('INTERNAL RECOVERY CONTEXT')
        ) {
          continue;
        }
        candidate = content;
        break;
      }

      if (!candidate) {
        return null;
      }

      const lengthThreshold = Math.max(200, trimmedFinal.length * 2);
      if (candidate.length < lengthThreshold) {
        return null;
      }

      console.log('ðŸ§¾ [SystemTools] Promoting hidden assistant message to finalMessage');
      return candidate;
    } catch (error) {
      console.warn('âš ï¸ [SystemTools] Failed to promote finalMessage:', error);
      return null;
    }
  }

  private ensurePlainObject(value: unknown): Record<string, any> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {};
    }

    return { ...(value as Record<string, any>) };
  }

  private sanitizeFollowUpSuggestions(value: unknown): string[] {
    if (!Array.isArray(value)) {
      return [];
    }

    const seen = new Set<string>();
    const normalized: string[] = [];

    value.forEach(entry => {
      if (typeof entry !== 'string') {
        return;
      }
      const trimmed = entry.trim();
      if (!trimmed) {
        return;
      }
      const key = trimmed.toLowerCase();
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      normalized.push(trimmed);
    });

    return normalized.slice(0, MAX_FOLLOW_UP_SUGGESTIONS);
  }

  private getVoiceLogPath(): string | null {
    const logPath = path.join(PathManager.getUserDataPath(), 'logs', 'voice-ws.log');
    if (fs.existsSync(logPath)) {
      return logPath;
    }
    return null;
  }

  private extractVoiceText(line: string): string {
    const textMatch = line.match(/\"text\":\"(.*?)\"/);
    if (textMatch && textMatch[1]) {
      return textMatch[1];
    }
    const resultMatch = line.match(/Direct buffer result: (.+)$/);
    if (resultMatch && resultMatch[1]) {
      return resultMatch[1];
    }
    return line.replace(/^\[[^\]]+\]\s*/, '').trim();
  }

  private readVoiceLogEntries(
    startMs: number,
    endMs: number
  ): Array<{ timestamp: string; text: string }> {
    const logPath = this.getVoiceLogPath();
    if (!logPath) return [];
    let data: string;
    try {
      data = fs.readFileSync(logPath, 'utf-8');
    } catch (err) {
      console.warn('âš ï¸ [SystemTools] Failed to read voice-ws log:', err);
      return [];
    }
    const lines = data.split('\n');
    const entries: Array<{ timestamp: string; text: string }> = [];
    for (const line of lines) {
      const tsMatch = line.match(/^\[([^\]]+)\]/);
      if (!tsMatch) continue;
      const ts = Date.parse(tsMatch[1]);
      if (Number.isNaN(ts)) continue;
      if (ts < startMs || ts > endMs) continue;
      entries.push({ timestamp: new Date(ts).toISOString(), text: this.extractVoiceText(line) });
    }
    return entries;
  }

  private detectRecentSpeechCutoff(): { suspected: boolean; entries: string[] } {
    const endMs = Date.now();
    const startMs = endMs - 20_000;
    const entries = this.readVoiceLogEntries(startMs, endMs);
    const cutoffEntries = entries.filter(e =>
      /Empty transcription|no_speech_prob|audio energy too low|skipping transcription/i.test(e.text)
    );
    return {
      suspected: cutoffEntries.length > 0,
      entries: cutoffEntries.slice(-5).map(e => `${e.timestamp} ${e.text}`),
    };
  }

  private getVoiceDebugDir(): string | null {
    const debugDir = path.join(PathManager.getUserDataPath(), 'logs', 'voice-debug');
    if (fs.existsSync(debugDir) && fs.lstatSync(debugDir).isDirectory()) {
      return debugDir;
    }
    return null;
  }

  private getVoiceLearningFramesPath(): string | null {
    const framesPath = path.join(
      PathManager.getUserDataPath(),
      'logs',
      'voice-learning',
      'frames.jsonl'
    );
    if (fs.existsSync(framesPath) && fs.lstatSync(framesPath).isFile()) {
      return framesPath;
    }
    return null;
  }

  private getVoiceLearningDirPath(): string {
    return path.join(PathManager.getUserDataPath(), 'logs', 'voice-learning');
  }

  private getSpeechClipMusicAnalysisCachePath(): string {
    return path.join(this.getVoiceLearningDirPath(), 'basic-pitch-index.json');
  }

  private ensureSpeechClipMusicAnalysisCacheLoaded(): void {
    if (this.speechClipMusicAnalysisCacheLoaded) {
      return;
    }
    this.speechClipMusicAnalysisCacheLoaded = true;
    const cachePath = this.getSpeechClipMusicAnalysisCachePath();
    if (!fs.existsSync(cachePath)) {
      return;
    }

    try {
      const raw = fs.readFileSync(cachePath, 'utf-8');
      const parsed = JSON.parse(raw) as { version?: number; entries?: SpeechClipMusicAnalysis[] };
      const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object' || typeof entry.audioPath !== 'string') {
          continue;
        }
        if (entry.status !== 'pending' && entry.status !== 'ready' && entry.status !== 'failed') {
          continue;
        }
        this.speechClipMusicAnalysisCache.set(entry.audioPath, entry);
      }
    } catch (error) {
      console.warn('⚠️ [SystemTools] Failed to read basic-pitch speech index:', error);
    }
  }

  private persistSpeechClipMusicAnalysisCache(): void {
    this.ensureSpeechClipMusicAnalysisCacheLoaded();
    const cachePath = this.getSpeechClipMusicAnalysisCachePath();
    try {
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      const payload = {
        version: 1,
        updatedAt: new Date().toISOString(),
        entries: Array.from(this.speechClipMusicAnalysisCache.values()),
      };
      const tmpPath = `${cachePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf-8');
      fs.renameSync(tmpPath, cachePath);
    } catch (error) {
      console.warn('⚠️ [SystemTools] Failed to persist basic-pitch speech index:', error);
    }
  }

  private readSpeechClipAudioFingerprint(
    audioPath: string
  ): { audioMtimeMs: number; audioSizeBytes: number } | null {
    try {
      const st = fs.statSync(audioPath);
      if (!st.isFile()) {
        return null;
      }
      return { audioMtimeMs: st.mtimeMs, audioSizeBytes: st.size };
    } catch {
      return null;
    }
  }

  private getSpeechClipMusicAnalysis(audioPath: string): SpeechClipMusicAnalysis | undefined {
    if (!audioPath) {
      return undefined;
    }
    this.ensureSpeechClipMusicAnalysisCacheLoaded();
    const cached = this.speechClipMusicAnalysisCache.get(audioPath);
    if (!cached) {
      return undefined;
    }

    const fingerprint = this.readSpeechClipAudioFingerprint(audioPath);
    if (!fingerprint) {
      return cached.status === 'pending' ? cached : undefined;
    }

    if (
      cached.audioMtimeMs !== undefined &&
      cached.audioSizeBytes !== undefined &&
      (cached.audioMtimeMs !== fingerprint.audioMtimeMs ||
        cached.audioSizeBytes !== fingerprint.audioSizeBytes)
    ) {
      this.speechClipMusicAnalysisCache.delete(audioPath);
      this.persistSpeechClipMusicAnalysisCache();
      return undefined;
    }

    if (cached.status === 'ready' && cached.midiPath && !fs.existsSync(cached.midiPath)) {
      this.speechClipMusicAnalysisCache.delete(audioPath);
      this.persistSpeechClipMusicAnalysisCache();
      return undefined;
    }

    return cached;
  }

  private setSpeechClipMusicAnalysis(entry: SpeechClipMusicAnalysis): void {
    this.ensureSpeechClipMusicAnalysisCacheLoaded();
    this.speechClipMusicAnalysisCache.set(entry.audioPath, entry);
    this.persistSpeechClipMusicAnalysisCache();
  }

  private decorateSpeechClipTagsWithMusicAnalysis(
    tags: string[],
    analysis?: SpeechClipMusicAnalysis
  ): string[] {
    if (!analysis) {
      return tags;
    }

    const next = new Set(tags);
    if (analysis.status === 'pending') {
      next.add('basic_pitch_pending');
      return Array.from(next);
    }

    if (analysis.status === 'failed') {
      next.add('basic_pitch_failed');
      return Array.from(next);
    }

    next.add('basic_pitch_ready');
    if (analysis.midiPath) {
      next.add('has_midi');
    }

    const noteCount = typeof analysis.noteCount === 'number' ? analysis.noteCount : 0;
    if (noteCount > 0) {
      next.add('music_notes_detected');
      next.add('likely_music');
      next.delete('likely_speech');
    } else {
      next.add('music_notes_empty');
    }
    return Array.from(next);
  }

  private parseVoiceTimestamp(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return value;
    }
    if (typeof value === 'string' && value.trim().length > 0) {
      const asNumber = Number(value);
      if (Number.isFinite(asNumber)) {
        return asNumber;
      }
      const parsed = Date.parse(value);
      if (!Number.isNaN(parsed)) {
        return parsed;
      }
    }
    return null;
  }

  private readVoiceLearningFrames(
    startMs: number,
    endMs: number
  ): Array<{
    timestampMs: number;
    sessionId: string;
    source: 'voice' | 'wake_word' | 'unknown';
    transcript: string;
    audioPath: string;
    staleAgeMs?: number;
    audioDurationMs?: number;
    speakers?: Array<{ speaker?: string; text?: string; start?: number; end?: number }>;
  }> {
    const framesPath = this.getVoiceLearningFramesPath();
    if (!framesPath) {
      return [];
    }

    let data = '';
    try {
      data = fs.readFileSync(framesPath, 'utf-8');
    } catch (err) {
      console.warn('⚠️ [SystemTools] Failed to read voice-learning frames:', err);
      return [];
    }

    const clips: Array<{
      timestampMs: number;
      sessionId: string;
      source: 'voice' | 'wake_word' | 'unknown';
      transcript: string;
      audioPath: string;
      staleAgeMs?: number;
      audioDurationMs?: number;
      speakers?: Array<{ speaker?: string; text?: string; start?: number; end?: number }>;
    }> = [];

    for (const rawLine of data.split('\n')) {
      const line = rawLine.trim();
      if (!line) {
        continue;
      }

      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;
        const timestampMs = this.parseVoiceTimestamp(parsed.timestamp);
        if (timestampMs === null || timestampMs < startMs || timestampMs > endMs) {
          continue;
        }

        const audioPath = typeof parsed.audioPath === 'string' ? parsed.audioPath : '';
        if (!audioPath) {
          continue;
        }

        const sourceRaw = typeof parsed.source === 'string' ? parsed.source : '';
        const source: 'voice' | 'wake_word' | 'unknown' =
          sourceRaw === 'voice' || sourceRaw === 'wake_word' ? sourceRaw : 'unknown';

        const transcript = typeof parsed.transcript === 'string' ? parsed.transcript : '';
        const sessionId = typeof parsed.sessionId === 'string' ? parsed.sessionId : 'unknown';
        const staleAgeMs =
          typeof parsed.staleAgeMs === 'number' && Number.isFinite(parsed.staleAgeMs)
            ? parsed.staleAgeMs
            : undefined;
        const audioDurationMs =
          typeof parsed.audioDurationMs === 'number' && Number.isFinite(parsed.audioDurationMs)
            ? parsed.audioDurationMs
            : undefined;
        const speakers = Array.isArray(parsed.speakers)
          ? (parsed.speakers.filter((speaker: unknown) => {
              return !!speaker && typeof speaker === 'object';
            }) as Array<{ speaker?: string; text?: string; start?: number; end?: number }>)
          : undefined;

        clips.push({
          timestampMs,
          sessionId,
          source,
          transcript,
          audioPath,
          staleAgeMs,
          audioDurationMs,
          speakers,
        });
      } catch {
        // Ignore malformed log lines.
      }
    }

    return clips;
  }

  private normalizeSpeechClipTags(value: unknown): string[] {
    if (!Array.isArray(value)) {
      return [];
    }

    const normalized: string[] = [];
    const seen = new Set<string>();
    for (const entry of value) {
      if (typeof entry !== 'string') {
        continue;
      }
      const tag = entry.trim().toLowerCase();
      if (!tag || seen.has(tag)) {
        continue;
      }
      seen.add(tag);
      normalized.push(tag);
    }
    return normalized;
  }

  private buildSpeechClipQueryTerms(query: string): string[] {
    if (!query) {
      return [];
    }

    const stopWords = new Set([
      'a',
      'an',
      'and',
      'for',
      'from',
      'in',
      'is',
      'my',
      'of',
      'on',
      'or',
      'the',
      'this',
      'to',
      'with',
    ]);

    const terms: string[] = [];
    const seen = new Set<string>();
    for (const rawTerm of query.split(/\s+/g)) {
      const term = rawTerm.trim().toLowerCase();
      if (!term || term.length <= 1 || stopWords.has(term) || seen.has(term)) {
        continue;
      }
      seen.add(term);
      terms.push(term);
    }
    return terms;
  }

  private isMidiSearchQuery(query: string): boolean {
    if (!query) {
      return false;
    }
    return /\b(midi|basic\s*pitch|musicxml|sheet\s*music|transcrib(?:e|ed|ing)|note(?:s)?|chord(?:s)?)\b/i.test(
      query
    );
  }

  private isMusicSearchQuery(query: string): boolean {
    if (!query) {
      return false;
    }
    if (this.isMidiSearchQuery(query)) {
      return true;
    }
    return /\b(music|song|humming|hum|melody|instrumental|beat|remix)\b/i.test(query);
  }

  private scoreSpeechClipForIntent(
    clip: { tags: string[]; musicAnalysis?: SpeechClipMusicAnalysis },
    opts: { midiIntent: boolean; musicIntent: boolean }
  ): number {
    let score = 0;
    const hasTag = (tag: string) => clip.tags.includes(tag);

    if (opts.midiIntent) {
      if (hasTag('has_midi')) {
        score += 1000;
      }
      if (hasTag('basic_pitch_ready')) {
        score += 400;
      }
      if (hasTag('music_notes_detected')) {
        score += 160;
      }
      if (hasTag('likely_music')) {
        score += 80;
      }
      if (hasTag('basic_pitch_pending')) {
        score += 20;
      }
      return score;
    }

    if (opts.musicIntent) {
      if (hasTag('likely_music')) {
        score += 200;
      }
      if (hasTag('music_notes_detected')) {
        score += 160;
      }
      if (hasTag('has_midi')) {
        score += 100;
      }
      if (hasTag('basic_pitch_ready')) {
        score += 50;
      }
    }

    return score;
  }

  private isLikelyMusicTranscript(text: string): boolean {
    if (!text) {
      return false;
    }
    if (
      /\b(music|song|melody|humming|hum|singing|sing|instrumental|beat|chorus|verse|hook)\b/i.test(
        text
      )
    ) {
      return true;
    }
    return /\b(la\s+){2,}la\b/i.test(text);
  }

  private inferSpeechClipTags(clip: {
    source: 'voice' | 'wake_word' | 'unknown';
    transcript: string;
    audioDurationMs?: number;
    speakers?: Array<{ speaker?: string; text?: string; start?: number; end?: number }>;
  }): string[] {
    const tags = new Set<string>();
    const transcript = clip.transcript.trim();
    const lowerTranscript = transcript.toLowerCase();
    const durationMs = typeof clip.audioDurationMs === 'number' ? clip.audioDurationMs : 0;

    tags.add(clip.source);
    tags.add('clip');

    if (transcript.length > 0) {
      tags.add('has_transcript');
    } else {
      tags.add('empty_transcript');
    }

    if (durationMs > 0) {
      tags.add('has_duration');
      if (durationMs >= 10000) {
        tags.add('long');
      } else if (durationMs <= 2000) {
        tags.add('short');
      }
    }

    if (clip.speakers && clip.speakers.length > 0) {
      tags.add('diarized');
      if (clip.speakers.length > 1) {
        tags.add('multi_speaker');
      }
    }

    const repeatedChar = /(.)\1{10,}/.test(lowerTranscript.replace(/\s+/g, ''));
    const nonAsciiChars = (transcript.match(/[^\x00-\x7F]/g) || []).length;
    const latinChars = (transcript.match(/[A-Za-z]/g) || []).length;
    const likelyMusicByTranscript = this.isLikelyMusicTranscript(transcript);
    const likelyMusicBySilenceOrNonspeech =
      durationMs >= 3000 &&
      (transcript.length === 0 || repeatedChar || (nonAsciiChars > 5 && latinChars === 0));

    if (likelyMusicByTranscript || likelyMusicBySilenceOrNonspeech) {
      tags.add('likely_music');
    } else if (transcript.length > 0) {
      tags.add('likely_speech');
    }

    return Array.from(tags);
  }

  private findRecentVoiceDebugAudio(windowSeconds: number): Array<{ path: string; mtime: number }> {
    const dir = this.getVoiceDebugDir();
    if (!dir) return [];
    const now = Date.now();
    const cutoff = now - windowSeconds * 1000;
    try {
      const entries = fs.readdirSync(dir);
      const files: Array<{ path: string; mtime: number }> = [];
      for (const entry of entries) {
        if (!entry.endsWith('.wav')) continue;
        const fullPath = path.join(dir, entry);
        try {
          const stats = fs.statSync(fullPath);
          if (stats.isFile() && stats.mtimeMs >= cutoff) {
            files.push({ path: fullPath, mtime: stats.mtimeMs });
          }
        } catch {
          // ignore bad entry
        }
      }
      return files.sort((a, b) => b.mtime - a.mtime);
    } catch {
      return [];
    }
  }

  private async handleReplaySpeech(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const windowSecondsRaw =
      typeof args?.windowSeconds === 'number' ? args.windowSeconds : undefined;
    const windowSeconds = Math.max(5, Math.min(windowSecondsRaw ?? 60, 600));
    const copyToSession = args?.copy_to_session !== false; // default true

    const recent = this.findRecentVoiceDebugAudio(windowSeconds);
    if (recent.length === 0) {
      return {
        content: [
          {
            type: 'text',
            text: `No speech audio found in the last ${windowSeconds}s (voice debug wavs).`,
          },
        ],
        isError: true,
        _meta: { action: 'replay_speech', success: false, windowSeconds },
      };
    }

    const target = recent[0];
    const playResult = await this.handlePlayAudio(
      { action: 'play_audio', path: target.path, copy_to_session: copyToSession },
      context
    );

    return {
      ...playResult,
      _meta: {
        ...(playResult._meta ?? {}),
        action: 'replay_speech',
        success: true,
        path: target.path,
        windowSeconds,
      },
    };
  }

  private async viewSpeech(
    args: Record<string, any>,
    _context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const endMs =
      typeof args.endTime === 'string' && args.endTime ? Date.parse(args.endTime) : Date.now();
    const windowSeconds =
      typeof args.windowSeconds === 'number' && args.windowSeconds > 0
        ? Math.min(Math.max(args.windowSeconds, 5), 600)
        : 30;
    const startMs =
      typeof args.startTime === 'string' && args.startTime
        ? Date.parse(args.startTime)
        : endMs - windowSeconds * 1000;

    const entries = this.readVoiceLogEntries(startMs, endMs);
    const contentLines = entries.length
      ? entries.map(e => `- ${e.timestamp}: ${e.text}`).join('\n')
      : 'No speech transcripts found in the requested window.';

    return {
      content: [
        {
          type: 'text',
          text: `Speech transcripts (${new Date(startMs).toISOString()} â€“ ${new Date(endMs).toISOString()}):\n${contentLines}`,
        },
      ],
      isError: false,
      _meta: {
        result: {
          action: 'view_speech',
          startTime: new Date(startMs).toISOString(),
          endTime: new Date(endMs).toISOString(),
          entries,
        },
      },
    };
  }

  private async handleListSpeechClips(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const endMs =
      typeof args?.endTime === 'string' && args.endTime ? Date.parse(args.endTime) : Date.now();
    if (Number.isNaN(endMs)) {
      return {
        content: [{ type: 'text', text: 'Invalid endTime. Use an ISO date string.' }],
        isError: true,
      };
    }

    const windowSeconds =
      typeof args?.windowSeconds === 'number' && Number.isFinite(args.windowSeconds)
        ? Math.min(Math.max(Math.trunc(args.windowSeconds), 5), 604800)
        : 3600;
    const startMs =
      typeof args?.startTime === 'string' && args.startTime
        ? Date.parse(args.startTime)
        : endMs - windowSeconds * 1000;
    if (Number.isNaN(startMs)) {
      return {
        content: [{ type: 'text', text: 'Invalid startTime. Use an ISO date string.' }],
        isError: true,
      };
    }

    const limitRaw =
      typeof args?.limit === 'number' && Number.isFinite(args.limit) ? args.limit : 50;
    const offsetRaw =
      typeof args?.offset === 'number' && Number.isFinite(args.offset) ? args.offset : 0;
    const limit = Math.min(Math.max(Math.trunc(limitRaw), 1), 500);
    const offset = Math.max(Math.trunc(offsetRaw), 0);
    const sessionFilter = typeof args?.sessionId === 'string' ? args.sessionId.trim() : '';
    const sourceFilterRaw =
      typeof args?.source === 'string' ? args.source.trim().toLowerCase() : 'any';
    const sourceFilter: 'any' | 'voice' | 'wake_word' =
      sourceFilterRaw === 'voice' || sourceFilterRaw === 'wake_word' ? sourceFilterRaw : 'any';
    const includeEmptyTranscripts = args?.includeEmptyTranscripts === true;
    const copyToSession = args?.copy_to_session === true;
    const sortRaw = typeof args?.sort === 'string' ? args.sort.trim().toLowerCase() : 'newest';
    const sort: 'newest' | 'oldest' = sortRaw === 'oldest' ? 'oldest' : 'newest';
    const queryRaw =
      typeof args?.query === 'string'
        ? args.query
        : typeof args?.transcriptQuery === 'string'
          ? args.transcriptQuery
          : '';
    const query = queryRaw.trim().toLowerCase();
    const queryTerms = this.buildSpeechClipQueryTerms(query);
    const midiIntent = this.isMidiSearchQuery(queryRaw);
    const musicIntent = this.isMusicSearchQuery(queryRaw);
    const tagsAny = this.normalizeSpeechClipTags(args?.tagsAny);
    const tagsAllRaw = this.normalizeSpeechClipTags(args?.tagsAll);
    const tagsAll = tagsAllRaw.length > 0 ? tagsAllRaw : this.normalizeSpeechClipTags(args?.tags);
    const hasExplicitTagFilters = tagsAny.length > 0 || tagsAll.length > 0;

    let clips = this.readVoiceLearningFrames(startMs, endMs).map(clip => {
      const musicAnalysis = this.getSpeechClipMusicAnalysis(clip.audioPath);
      const tags = this.decorateSpeechClipTagsWithMusicAnalysis(
        this.inferSpeechClipTags(clip),
        musicAnalysis
      );
      const searchText = [
        clip.transcript,
        clip.sessionId,
        clip.audioPath,
        path.basename(clip.audioPath, path.extname(clip.audioPath)),
        musicAnalysis?.midiPath || '',
        musicAnalysis?.status || '',
        tags.join(' '),
      ]
        .join(' ')
        .toLowerCase();
      return { ...clip, tags, searchText, musicAnalysis };
    });
    if (sessionFilter) {
      clips = clips.filter(clip => clip.sessionId === sessionFilter);
    }
    if (sourceFilter !== 'any') {
      clips = clips.filter(clip => clip.source === sourceFilter);
    }
    if (!includeEmptyTranscripts) {
      clips = clips.filter(clip => clip.transcript.trim().length > 0);
    }
    if (queryTerms.length > 0) {
      clips = clips.filter(clip => queryTerms.every(term => clip.searchText.includes(term)));
    } else if (query) {
      clips = clips.filter(clip => clip.searchText.includes(query));
    }
    if (tagsAny.length > 0) {
      clips = clips.filter(clip => tagsAny.some(tag => clip.tags.includes(tag)));
    }
    if (tagsAll.length > 0) {
      clips = clips.filter(clip => tagsAll.every(tag => clip.tags.includes(tag)));
    }

    if (!hasExplicitTagFilters) {
      if (midiIntent) {
        const midiTagged = clips.filter(
          clip => clip.tags.includes('has_midi') || clip.tags.includes('basic_pitch_ready')
        );
        if (midiTagged.length > 0) {
          clips = midiTagged;
        } else {
          const likelyMusic = clips.filter(
            clip => clip.tags.includes('likely_music') || clip.tags.includes('basic_pitch_pending')
          );
          if (likelyMusic.length > 0) {
            clips = likelyMusic;
          }
        }
      } else if (musicIntent) {
        const likelyMusic = clips.filter(
          clip =>
            clip.tags.includes('likely_music') ||
            clip.tags.includes('music_notes_detected') ||
            clip.tags.includes('has_midi')
        );
        if (likelyMusic.length > 0) {
          clips = likelyMusic;
        }
      }
    }

    clips.sort((a, b) => {
      const scoreDelta =
        this.scoreSpeechClipForIntent(b, { midiIntent, musicIntent }) -
        this.scoreSpeechClipForIntent(a, { midiIntent, musicIntent });
      if (scoreDelta !== 0) {
        return scoreDelta;
      }
      return sort === 'oldest' ? a.timestampMs - b.timestampMs : b.timestampMs - a.timestampMs;
    });

    const total = clips.length;
    const page = clips.slice(offset, offset + limit);
    const hasMore = offset + page.length < total;

    const requesterSessionId = context?.sessionId;
    const requesterAgentId = context?.agentId || 'root-agent';
    const responseClips = page.map(clip => {
      const audioExists = fs.existsSync(clip.audioPath);
      let sessionAssetUri: string | undefined;

      if (copyToSession && requesterSessionId && audioExists) {
        try {
          const userDataDir = PathManager.getUserDataPath();
          const artifactsDir = path.join(userDataDir, 'sessions', requesterSessionId, 'artifacts');
          fs.mkdirSync(artifactsDir, { recursive: true });
          const filename = path.basename(clip.audioPath);
          fs.copyFileSync(clip.audioPath, path.join(artifactsDir, filename));
          sessionAssetUri = `aglit-ai-dev://session/sessions/${requesterSessionId}/artifacts/${filename}`;
        } catch (err) {
          console.warn('[SystemToolsProvider] Failed to copy speech clip to session:', err);
        }
      }

      return {
        id: path.basename(clip.audioPath, path.extname(clip.audioPath)) || String(clip.timestampMs),
        timestamp: new Date(clip.timestampMs).toISOString(),
        sessionId: clip.sessionId,
        source: clip.source,
        transcript: clip.transcript,
        audioPath: clip.audioPath,
        audioExists,
        sessionAssetUri,
        audioDurationMs: clip.audioDurationMs,
        staleAgeMs: clip.staleAgeMs,
        speakers: clip.speakers,
        tags: clip.tags,
        midiPath: clip.musicAnalysis?.midiPath,
        musicAnalysis: clip.musicAnalysis
          ? {
              status: clip.musicAnalysis.status,
              updatedAt: clip.musicAnalysis.updatedAt,
              midiPath: clip.musicAnalysis.midiPath,
              noteCount: clip.musicAnalysis.noteCount,
              rawNoteCount: clip.musicAnalysis.rawNoteCount,
              elapsedMs: clip.musicAnalysis.elapsedMs,
              error: clip.musicAnalysis.error,
            }
          : undefined,
      };
    });

    const resultPayload = {
      action: 'list_speech_clips',
      success: true,
      windowStart: new Date(startMs).toISOString(),
      windowEnd: new Date(endMs).toISOString(),
      limit,
      offset,
      total,
      returned: responseClips.length,
      hasMore,
      clips: responseClips,
    };

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(resultPayload),
        },
      ],
      isError: false,
      _meta: {
        result: resultPayload,
      },
    };
  }

  private extractToolResultPreview(response: unknown): {
    previewText: string;
    assistantMessage: string | null;
    parsedPayload: Record<string, unknown> | null;
  } {
    const maxPreviewLength = 4000;
    const textChunks: string[] = [];

    if (
      response &&
      typeof response === 'object' &&
      Array.isArray((response as { content?: unknown[] }).content)
    ) {
      for (const item of (response as { content: unknown[] }).content) {
        if (
          item &&
          typeof item === 'object' &&
          (item as { type?: unknown }).type === 'text' &&
          typeof (item as { text?: unknown }).text === 'string'
        ) {
          textChunks.push((item as { text: string }).text);
        }
      }
    } else if (typeof response === 'string') {
      textChunks.push(response);
    } else if (response !== null && response !== undefined) {
      try {
        textChunks.push(JSON.stringify(response, null, 2));
      } catch {
        textChunks.push(String(response));
      }
    }

    const combinedText = textChunks.join('\n').trim();
    let parsedPayload: Record<string, unknown> | null = null;
    let assistantMessage: string | null = null;
    const metaResultPayload =
      response &&
      typeof response === 'object' &&
      (response as { _meta?: unknown })._meta &&
      typeof (response as { _meta?: unknown })._meta === 'object' &&
      (response as { _meta: { result?: unknown } })._meta.result &&
      typeof (response as { _meta: { result?: unknown } })._meta.result === 'object' &&
      !Array.isArray((response as { _meta: { result?: unknown } })._meta.result)
        ? ((response as { _meta: { result: Record<string, unknown> } })._meta.result as Record<
            string,
            unknown
          >)
        : null;

    for (const chunk of textChunks) {
      const trimmed = chunk.trim();
      if (!trimmed) {
        continue;
      }
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsedPayload = parsed as Record<string, unknown>;
          const nestedData = parsedPayload.data;
          if (
            nestedData &&
            typeof nestedData === 'object' &&
            typeof (nestedData as Record<string, unknown>).responseText === 'string'
          ) {
            assistantMessage = String((nestedData as Record<string, unknown>).responseText).trim();
            break;
          }
          if (typeof parsedPayload.responseText === 'string') {
            assistantMessage = String(parsedPayload.responseText).trim();
            break;
          }
          if (typeof parsedPayload.message === 'string') {
            assistantMessage = String(parsedPayload.message).trim();
            break;
          }
        }
      } catch {
        // Non-JSON text chunk, continue scanning.
      }
    }

    if (!assistantMessage && metaResultPayload) {
      if (typeof metaResultPayload.responseText === 'string') {
        assistantMessage = metaResultPayload.responseText.trim();
      } else if (typeof metaResultPayload.message === 'string') {
        assistantMessage = metaResultPayload.message.trim();
      } else if (typeof metaResultPayload.finalMessage === 'string') {
        assistantMessage = metaResultPayload.finalMessage.trim();
      }
    }

    const previewTextSource =
      assistantMessage ||
      combinedText ||
      this.buildToolResultMetaPreview(metaResultPayload) ||
      'No response text found.';
    const previewText = previewTextSource.slice(0, maxPreviewLength);
    return {
      previewText,
      assistantMessage,
      parsedPayload: parsedPayload ?? metaResultPayload,
    };
  }

  private buildToolResultMetaPreview(payload: Record<string, unknown> | null): string | null {
    if (!payload) {
      return null;
    }

    if (
      payload.action === 'launch' &&
      typeof payload.provider === 'string' &&
      typeof payload.projectPath === 'string'
    ) {
      const mode = typeof payload.mode === 'string' ? payload.mode : 'unknown';
      const terminalId =
        typeof payload.terminalId === 'string' || typeof payload.terminalId === 'number'
          ? ` Terminal ID: ${payload.terminalId}.`
          : '';
      return `Started ${payload.provider} code session in ${mode} mode at ${payload.projectPath}.${terminalId}`;
    }

    if (typeof payload.message === 'string' && payload.message.trim().length > 0) {
      return payload.message.trim();
    }

    return null;
  }

  private sanitizeToolResultPayloadForModel(
    payload: Record<string, unknown> | null,
    options: { redactPresentation?: boolean } = { redactPresentation: true }
  ): Record<string, unknown> | null {
    if (!payload) {
      return null;
    }

    const REDACTED_KEYS = new Set([
      'displayname',
      'resolvedtoolid',
      'appicon',
      'actionlabel',
      'preview',
      'appid',
      'website',
      'presentation',
      'requiresapproval',
    ]);

    const MAX_STRING_CHARS = 16_000;
    const MAX_ARRAY_ENTRIES = 100;
    const MAX_OBJECT_ENTRIES = 200;
    const MAX_VISITED_VALUES = 2_000;
    let visitedValues = 0;

    const sanitizeValue = (value: unknown, depth: number): unknown => {
      visitedValues += 1;
      if (visitedValues > MAX_VISITED_VALUES) {
        return '[Truncated: result value limit reached]';
      }
      if (depth > 20) {
        return '[Truncated]';
      }

      if (Array.isArray(value)) {
        const bounded = value
          .slice(0, MAX_ARRAY_ENTRIES)
          .map(entry => sanitizeValue(entry, depth + 1));
        if (value.length > MAX_ARRAY_ENTRIES) {
          bounded.push(`[Truncated: ${value.length - MAX_ARRAY_ENTRIES} more entries]`);
        }
        return bounded;
      }

      if (value && typeof value === 'object') {
        const next: Record<string, unknown> = {};
        const entries = Object.entries(value as Record<string, unknown>);
        for (const [rawKey, entryValue] of entries.slice(0, MAX_OBJECT_ENTRIES)) {
          const key = rawKey.toLowerCase();
          if (options.redactPresentation !== false && REDACTED_KEYS.has(key)) {
            continue;
          }
          if (
            options.redactPresentation !== false &&
            (key.startsWith('x_aglit_') || key.startsWith('x_aglit_ai_'))
          ) {
            continue;
          }
          next[rawKey] = sanitizeValue(entryValue, depth + 1);
        }
        if (entries.length > MAX_OBJECT_ENTRIES) {
          next.__truncatedKeys = entries.length - MAX_OBJECT_ENTRIES;
        }
        return next;
      }

      if (typeof value === 'string' && value.length > MAX_STRING_CHARS) {
        return `${value.slice(0, MAX_STRING_CHARS)}\n[Truncated: ${value.length - MAX_STRING_CHARS} more characters]`;
      }

      return value;
    };

    return sanitizeValue(payload, 0) as Record<string, unknown>;
  }

  private async handleViewToolResult(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const ORPHANED_EXECUTION_MIN_AGE_MS = 90_000;
    const normalizeBrowserTabId = (value: unknown): string | null => {
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) {
          return null;
        }
        const parsed = Number(trimmed);
        return Number.isFinite(parsed) ? String(Math.trunc(parsed)) : null;
      }
      if (typeof value === 'number' && Number.isFinite(value)) {
        return String(Math.trunc(value));
      }
      return null;
    };
    const normalizeBrowserWindowTarget = (value: unknown): string | null => {
      if (typeof value === 'string') {
        const trimmed = value.trim();
        return trimmed.length > 0 ? trimmed : null;
      }
      if (typeof value === 'number' && Number.isFinite(value)) {
        return String(Math.trunc(value));
      }
      return null;
    };
    const buildCustomWebFallbackHint = (params: {
      toolName: string;
      tabId: string | null;
      windowId: string | null;
    }): string | null => {
      if (!/^custom_web_/i.test(params.toolName)) {
        return null;
      }
      if (params.tabId) {
        return `Fallback hint: use p1_browser on tabId="${params.tabId}" to finish the flow from the current page (upload/submit/download) instead of retrying the same custom tool immediately.`;
      }
      if (params.windowId) {
        return `Fallback hint: use p1_browser on windowId="${params.windowId}" to finish the flow from the current page (upload/submit/download) instead of retrying the same custom tool immediately.`;
      }
      return 'Fallback hint: use p1_browser to inspect the existing provider tab and finish the flow manually (upload/submit/download) instead of retrying the same custom tool immediately.';
    };

    const toolExecutionIdRaw = args.toolExecutionId ?? args.tool_execution_id;
    const toolExecutionId = typeof toolExecutionIdRaw === 'string' ? toolExecutionIdRaw.trim() : '';
    if (!toolExecutionId) {
      return {
        content: [{ type: 'text', text: 'toolExecutionId is required.' }],
        isError: true,
      };
    }

    const sessionIdRaw = args.sessionId ?? args.session_id ?? context?.sessionId;
    const sessionId = typeof sessionIdRaw === 'string' ? sessionIdRaw.trim() : '';
    if (!sessionId) {
      return {
        content: [{ type: 'text', text: 'sessionId is required.' }],
        isError: true,
      };
    }

    const agentIdRaw = args.agentId ?? args.agent_id ?? context?.agentId ?? 'root-agent';
    const agentId =
      typeof agentIdRaw === 'string' && agentIdRaw.trim() ? agentIdRaw.trim() : 'root-agent';
    const userDataPath = PathManager.getUserDataPath();
    const topLevelSessionPath = path.join(userDataPath, 'sessions', sessionId);
    const agentSessionPath = path.join(userDataPath, 'agents', agentId, 'sessions', sessionId);
    const suffix = `_${toolExecutionId}.json`;
    const candidateSessionPaths = [topLevelSessionPath, agentSessionPath];
    const sessionPath =
      candidateSessionPaths.find(candidatePath => {
        try {
          return fs
            .readdirSync(path.join(candidatePath, 'tool-use'))
            .some(name => name.endsWith(suffix));
        } catch {
          return false;
        }
      }) ?? (fs.existsSync(topLevelSessionPath) ? topLevelSessionPath : agentSessionPath);
    const toolUseDir = path.join(sessionPath, 'tool-use');

    let toolUseEntries: string[];
    try {
      toolUseEntries = await fs.promises.readdir(toolUseDir);
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return {
          content: [
            {
              type: 'text',
              text: `No tool-use records found for session ${sessionId}.`,
            },
          ],
          isError: true,
        };
      }
      return {
        content: [
          {
            type: 'text',
            text: `Failed to read tool-use records: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        isError: true,
      };
    }

    const matchingPaths = await Promise.all(
      toolUseEntries
        .filter(name => name.endsWith(suffix))
        .map(async name => {
          const filePath = path.join(toolUseDir, name);
          const stats = await fs.promises.stat(filePath);
          return { filePath, mtimeMs: stats.mtimeMs, size: stats.size };
        })
    );

    if (matchingPaths.length === 0) {
      return {
        content: [
          {
            type: 'text',
            text: `No tool result found for toolExecutionId ${toolExecutionId} in session ${sessionId}.`,
          },
        ],
        isError: true,
      };
    }

    const latestMatch = matchingPaths.sort((a, b) => b.mtimeMs - a.mtimeMs)[0];
    const toolUseFilePath = latestMatch.filePath;
    const MAX_TOOL_RESULT_READ_BYTES = 4 * 1024 * 1024;
    if (latestMatch.size > MAX_TOOL_RESULT_READ_BYTES) {
      const resultPayload = {
        action: 'view_tool_result',
        status: 'failed',
        toolExecutionId,
        toolName: 'unknown',
        isExecuting: false,
        isError: true,
        oversized: true,
        sizeBytes: latestMatch.size,
        maxReadableBytes: MAX_TOOL_RESULT_READ_BYTES,
        error:
          'The persisted tool result is too large to load safely. Re-run the originating read with explicit limits or inspect a bounded artifact range.',
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(resultPayload) }],
        isError: false,
        _meta: {
          result: {
            action: 'view_tool_result',
            status: 'failed',
            toolExecutionId,
            toolName: 'unknown',
            isExecuting: false,
            isError: true,
          },
        },
      };
    }
    let parsed: Record<string, unknown>;
    try {
      const raw = await fs.promises.readFile(toolUseFilePath, 'utf-8');
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch (error) {
      return {
        content: [
          {
            type: 'text',
            text: `Failed to read tool result file ${toolUseFilePath}: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        isError: true,
      };
    }

    const request =
      parsed.request && typeof parsed.request === 'object'
        ? (parsed.request as Record<string, unknown>)
        : {};
    const response =
      parsed.response && typeof parsed.response === 'object'
        ? (parsed.response as Record<string, unknown>)
        : {};
    const metadata =
      parsed.metadata && typeof parsed.metadata === 'object'
        ? (parsed.metadata as Record<string, unknown>)
        : {};

    const pendingNativeApproval = isPendingNativeApprovalRecord(parsed as Record<string, unknown>);
    const isExecuting = pendingNativeApproval ? true : metadata.isExecuting === true;
    const isError = parsed.isError === true || response.isError === true;
    const toolName =
      typeof request.toolName === 'string'
        ? request.toolName
        : typeof metadata.resolvedToolId === 'string'
          ? metadata.resolvedToolId
          : 'unknown';
    const requestArgs =
      request.arguments && typeof request.arguments === 'object'
        ? (request.arguments as Record<string, unknown>)
        : {};
    const tabId = normalizeBrowserTabId(requestArgs.tabId);
    const windowId = normalizeBrowserWindowTarget(requestArgs.windowId);
    const fallbackHint = buildCustomWebFallbackHint({ toolName, tabId, windowId });
    const toolRecordAgeMs = Math.max(0, Date.now() - latestMatch.mtimeMs);
    const isToolExecutionStillActive =
      typeof (this.agentService as any)?.isToolExecutionActiveForSession === 'function'
        ? (this.agentService as any).isToolExecutionActiveForSession(sessionId, toolExecutionId)
        : null;

    const orphanedExecutionDetected =
      !pendingNativeApproval &&
      isExecuting &&
      isToolExecutionStillActive === false &&
      toolRecordAgeMs >= ORPHANED_EXECUTION_MIN_AGE_MS;

    if (orphanedExecutionDetected) {
      const orphanedMessage = [
        `Execution appears orphaned after ${(toolRecordAgeMs / 1000).toFixed(1)}s (isExecuting=true but no active execution is registered).`,
        `toolExecutionId: ${toolExecutionId}`,
        `tool: ${toolName}`,
        fallbackHint || null,
        'Treat this as a terminal failure and recover now.',
      ]
        .filter(Boolean)
        .join(' ');
      try {
        const nextMetadata = {
          ...metadata,
          isExecuting: false,
          orphanedExecution: true,
          completedAt: new Date().toISOString(),
        };
        const nextRecord = {
          ...parsed,
          isError: true,
          response: {
            isError: true,
            content: [{ type: 'text', text: orphanedMessage }],
          },
          metadata: nextMetadata,
        };
        await fs.promises.writeFile(toolUseFilePath, JSON.stringify(nextRecord, null, 2), 'utf-8');
      } catch {
        // Best effort only: surface the orphaned hint even if persistence fails.
      }
    }

    const stillRunningNotice = isExecuting
      ? [
          'Tool is still executing. This is not a completed result.',
          'Next step: call p1_system action="wait" with the same tool_execution_id, then call action="view_tool_result" again after wait returns.',
          'Do not start a duplicate fallback for the same user request unless this tool later finishes with an actual error or the user asks for an alternate approach.',
          fallbackHint || null,
        ].join(' ')
      : null;

    const resolvedIsExecuting = orphanedExecutionDetected ? false : isExecuting;
    const resolvedIsError = orphanedExecutionDetected ? true : isError;
    const resolvedStatus = resolvedIsExecuting
      ? 'pending'
      : resolvedIsError
        ? 'failed'
        : 'completed';
    const resolvedResponse: Record<string, unknown> = orphanedExecutionDetected
      ? {
          isError: true,
          content: [
            {
              type: 'text',
              text: `Execution appears orphaned and has been marked as failed. ${fallbackHint ?? ''}`.trim(),
            },
          ],
        }
      : response;
    const modelResponse = this.sanitizeToolResultPayloadForModel(resolvedResponse);
    const resultPayload = buildDeferredActionResult({
      status: resolvedStatus,
      toolExecutionId,
      toolName,
      isExecuting: resolvedIsExecuting,
      isError: resolvedIsError,
      ...(stillRunningNotice ? { nextStepHint: stillRunningNotice } : {}),
      ...(orphanedExecutionDetected
        ? {
            orphanedExecution: true,
            nextStepHint:
              `Treat this execution as failed and recover now.` +
              (fallbackHint ? ` ${fallbackHint}` : ''),
          }
        : {}),
      ...(fallbackHint ? { fallbackHint } : {}),
      ...(!resolvedIsExecuting && modelResponse ? { response: modelResponse } : {}),
    });

    return {
      content: [{ type: 'text', text: JSON.stringify(resultPayload) }],
      isError: false,
      _meta: {
        result: buildDeferredActionAudit(resultPayload),
      },
    };
  }

  // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // REMOTE MCP â€“ Support Methods
  //
  // These are ONLY invoked by the remote MCP HTTP server using:
  //   SystemToolsProvider.executeTool(name, args, null, { sessionId, agentId })
  //
  // They:
  //   â€¢ Append to the session timeline (session history)
  //   â€¢ Best-effort emit events via emitEventToSession (if applicable)
  // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  private ensureSessionPaths(
    agentId: string,
    sessionId: string,
    explicitSessionPath?: string | null
  ): {
    sessionPath: string;
  } {
    const userDataPath = PathManager.getUserDataPath();
    const normalizedExplicitPath =
      typeof explicitSessionPath === 'string' && explicitSessionPath.trim().length > 0
        ? path.resolve(explicitSessionPath.trim())
        : null;
    const allowedSessionRoots = [
      path.join(userDataPath, 'sessions'),
      path.join(userDataPath, 'agents', agentId, 'sessions'),
    ].map(root => path.resolve(root));
    const isAllowedExplicitPath =
      normalizedExplicitPath !== null &&
      path.basename(normalizedExplicitPath) === sessionId &&
      allowedSessionRoots.some(root => {
        const relative = path.relative(root, normalizedExplicitPath);
        return relative === sessionId;
      });
    const agentSessionPath = path.join(userDataPath, 'agents', agentId, 'sessions', sessionId);
    // Agent-scoped storage is canonical. Merely finding a legacy top-level directory must never
    // redirect writes away from the agent timeline: that split one logical chat into two histories
    // and left request_clarification waiting in a different copy than the user's raw reply.
    // A caller that genuinely owns a legacy top-level session may still pass that exact validated
    // path explicitly while it is migrated.
    const sessionPath = isAllowedExplicitPath ? normalizedExplicitPath : agentSessionPath;
    try {
      if (!fs.existsSync(sessionPath)) {
        fs.mkdirSync(sessionPath, { recursive: true });
      }
    } catch (error) {
      console.warn(
        'âš ï¸ [SystemToolsProvider] Failed to ensure session directory for MCP:',
        error
      );
    }

    ensureSessionTimeline(sessionPath);
    return { sessionPath };
  }

  private resolveExplicitSessionPathFromContext(context?: ToolExecutionContext): string | null {
    const metadata = context?.metadata ?? {};
    if (typeof metadata.conversationSessionPath === 'string') {
      return metadata.conversationSessionPath;
    }
    if (typeof metadata.sessionPath === 'string') {
      return metadata.sessionPath;
    }
    return null;
  }

  private async mcpCopyMessage(
    role: 'user' | 'assistant',
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const sessionId = context?.sessionId;
    const agentId = context?.agentId;

    if (!sessionId || !agentId) {
      return {
        content: [
          {
            type: 'text',
            text: 'Missing sessionId/agentId in MCP context',
          },
        ],
        isError: true,
      };
    }

    const message = (args?.message ?? '').toString().trim();
    if (!message) {
      return {
        content: [
          {
            type: 'text',
            text: 'Message is required',
          },
        ],
        isError: true,
      };
    }

    const explicitSessionPath = this.resolveExplicitSessionPathFromContext(context);
    const { sessionPath } = this.ensureSessionPaths(agentId, sessionId, explicitSessionPath);

    const logEntry = {
      role,
      content: message,
      timestamp: new Date().toISOString(),
      metadata: {
        provider: 'remote-mcp',
        mode: 'remote-mcp',
      },
    };

    try {
      appendSessionTimelineEntry(sessionPath, logEntry);
    } catch (error) {
      console.warn(
        'âš ï¸ [SystemToolsProvider] Failed to log MCP message to session timeline:',
        error
      );
    }

    // Best-effort live event
    try {
      emitEventToSession(sessionId, {
        type: 'message_added',
        message: {
          role,
          content: message,
          timestamp: new Date().toISOString(),
        },
      });
    } catch (error) {
      console.warn(
        'âš ï¸ [SystemToolsProvider] emitEventToSession failed for message_added:',
        error
      );
    }

    return {
      content: [{ type: 'text', text: `Recorded ${role} message for MCP session` }],
      isError: false,
    };
  }

  private async mcpStopSession(
    args: Record<string, any> | undefined,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const sessionId = context?.sessionId;
    const agentId = context?.agentId;

    if (!sessionId || !agentId) {
      return {
        content: [
          {
            type: 'text',
            text: 'Missing sessionId/agentId in MCP context',
          },
        ],
        isError: true,
      };
    }

    await this.mcpCopyMessage(
      'assistant',
      {
        message: args?.last_message,
      },
      context
    );

    const explicitSessionPath = this.resolveExplicitSessionPathFromContext(context);
    const { sessionPath } = this.ensureSessionPaths(agentId, sessionId, explicitSessionPath);

    const systemEntry = {
      role: 'system',
      content: 'Remote MCP session ended.',
      timestamp: new Date().toISOString(),
      metadata: {
        provider: 'remote-mcp',
        mode: 'remote-mcp',
      },
    };

    try {
      appendSessionTimelineEntry(sessionPath, systemEntry);
    } catch (error) {
      console.warn(
        'âš ï¸ [SystemToolsProvider] Failed to log MCP session end to session timeline:',
        error
      );
    }

    try {
      await this.remoteMcpSessionService.finalizeSession(agentId, sessionId);
    } catch (error) {
      console.warn('âš ï¸ [SystemToolsProvider] Failed to finalize remote MCP session:', error);
    }

    // Best-effort stop event (mirrors executeInvocationHandler)
    try {
      emitEventToSession(sessionId, {
        type: 'session_stop',
        success: true,
        exitCode: 0,
        signal: null,
        duration: 0,
        sessionId,
        agentId,
        status: 'ended',
        reason: 'remote_mcp_completed',
      });
    } catch (error) {
      console.warn(
        'âš ï¸ [SystemToolsProvider] emitEventToSession failed for session_stop:',
        error
      );
    }

    return {
      content: [{ type: 'text', text: 'MCP session ended' }],
      isError: false,
    };
  }

  // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // UI TOOL HANDLERS
  // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  private async handleExpandLiveStream(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const streamId = args?.stream_id;
    if (!streamId || typeof streamId !== 'string') {
      return {
        content: [{ type: 'text', text: 'stream_id is required' }],
        isError: true,
      };
    }

    const sessionId = context?.sessionId;
    if (!sessionId) {
      return {
        content: [{ type: 'text', text: 'No active session context' }],
        isError: true,
      };
    }

    const executionMetadata = context?.metadata ?? {};
    const isBackgroundTaskExecution =
      typeof executionMetadata.taskId === 'string' ||
      typeof executionMetadata.taskRunId === 'string' ||
      executionMetadata.hiddenFromConversation === true;
    if (isBackgroundTaskExecution) {
      return {
        content: [
          {
            type: 'text',
            text: 'Background task execution cannot expand the Aglit UI. Use p1_livestream action="view" or action="get" for proof; only the user may open a stream preview.',
          },
        ],
        isError: true,
      };
    }

    // Emit event to frontend to expand the stream
    emitEventToSession(sessionId, {
      type: 'live_stream_expand',
      streamId,
      expanded: true,
    });

    const action = typeof args.action === 'string' ? args.action : 'expand';
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            action,
            success: true,
            stream_id: streamId,
            message: `Expanded live stream ${streamId} to full screen`,
          }),
        },
      ],
      isError: false,
      _meta: {
        action,
        success: true,
        stream_id: streamId,
      },
    };
  }

  private async handleFocusLiveStream(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const streamId = args?.stream_id;
    if (!streamId || typeof streamId !== 'string') {
      return {
        content: [{ type: 'text', text: 'stream_id is required' }],
        isError: true,
      };
    }

    const sessionId = context?.sessionId;
    if (!sessionId) {
      return {
        content: [{ type: 'text', text: 'No active session context' }],
        isError: true,
      };
    }

    emitEventToSession(sessionId, {
      type: 'live_stream_focus',
      streamId,
    });

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            action: 'focus',
            success: true,
            stream_id: streamId,
            message: `Focused live stream ${streamId}`,
          }),
        },
      ],
      isError: false,
      _meta: {
        action: 'focus',
        success: true,
        stream_id: streamId,
      },
    };
  }

  private async handlePlayAudio(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const filePath = args?.path;
    const copyToSession = args?.copy_to_session ?? false;
    const startTime = typeof args?.start_time === 'number' ? args.start_time : undefined;
    const endTime = typeof args?.end_time === 'number' ? args.end_time : undefined;
    const duration = typeof args?.duration === 'number' ? args.duration : undefined;

    if (!filePath || typeof filePath !== 'string') {
      return {
        content: [{ type: 'text', text: 'path is required' }],
        isError: true,
      };
    }

    // Expand home directory
    const expandedPath = filePath.startsWith('~')
      ? path.join(process.env.HOME || '', filePath.slice(1))
      : filePath;

    // Check if file exists
    if (!fs.existsSync(expandedPath)) {
      return {
        content: [{ type: 'text', text: `Audio file not found: ${expandedPath}` }],
        isError: true,
      };
    }

    const sessionId = context?.sessionId;
    const agentId = context?.agentId || 'root-agent';
    let sessionAssetUri: string | undefined;

    // Copy to session folder if requested (for remote playback)
    if (copyToSession && sessionId) {
      try {
        const userDataDir = PathManager.getUserDataPath();
        const sessionPath = path.join(userDataDir, 'sessions', sessionId);
        const artifactsDir = path.join(sessionPath, 'artifacts');
        fs.mkdirSync(artifactsDir, { recursive: true });

        const filename = path.basename(expandedPath);
        const destPath = path.join(artifactsDir, filename);
        fs.copyFileSync(expandedPath, destPath);

        sessionAssetUri = `aglit-ai-dev://session/sessions/${sessionId}/artifacts/${filename}`;
      } catch (err) {
        console.warn('[SystemToolsProvider] Failed to copy audio to session:', err);
      }
    }

    // Build range info for message
    let rangeInfo = '';
    if (startTime !== undefined || endTime !== undefined || duration !== undefined) {
      const parts: string[] = [];
      if (startTime !== undefined) parts.push(`from ${startTime}s`);
      if (endTime !== undefined) parts.push(`to ${endTime}s`);
      else if (duration !== undefined) parts.push(`for ${duration}s`);
      rangeInfo = ` (${parts.join(' ')})`;
    }

    // Emit event to frontend to play the audio
    if (sessionId) {
      emitEventToSession(sessionId, {
        type: 'play_media',
        mediaType: 'audio',
        path: expandedPath,
        sessionAssetUri,
        startTime,
        endTime,
        duration,
      });
    }

    // Also publish a file live stream so the in-app stream dock can render an audio player.
    if (sessionId && sessionAssetUri) {
      const now = Date.now();
      const sanitizeForPath = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, '_');
      const streamId = sanitizeForPath(
        `play-audio-${path.basename(expandedPath)}-${now.toString(36)}`
      );
      const frame: VisualFrame = { type: 'visual', path: sessionAssetUri, timestamp: now };
      const snapshot: LiveStream = {
        streamId,
        sessionId,
        agentId,
        appId: WELL_KNOWN_APP_IDS.FILE,
        appName: 'Audio',
        windowId: sessionAssetUri,
        windowName: path.basename(expandedPath),
        timestamp: now,
        updatedAt: now,
        status: 'ended',
        frames: [frame],
      };
      try {
        await this.liveStreamService.publishEvent(agentId, sessionId, snapshot);
        await this.liveStreamService.persistStreamSnapshot({
          agentId,
          sessionId,
          streamId,
          streamType: 'file',
          snapshot,
        });
      } catch (error) {
        console.warn('[SystemToolsProvider] Failed to publish play_audio live stream:', error);
      }
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            action: 'play_audio',
            success: true,
            path: expandedPath,
            sessionAssetUri,
            startTime,
            endTime,
            duration,
            message: `Playing audio: ${path.basename(expandedPath)}${rangeInfo}`,
          }),
        },
      ],
      isError: false,
      _meta: {
        action: 'play_audio',
        success: true,
        path: expandedPath,
        sessionAssetUri,
        startTime,
        endTime,
        duration,
      },
    };
  }

  private async handleStartAudioRecording(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const sessionId = args?.sessionId || context?.sessionId || 'default';
    const agentId = context?.agentId;
    const captureMicrophoneAudio = args?.captureMicrophoneAudio !== false;
    const captureSpeakerAudio = args?.captureSpeakerAudio === true;
    const filename = typeof args?.filename === 'string' ? args.filename : undefined;

    if (!captureMicrophoneAudio && !captureSpeakerAudio) {
      return {
        content: [
          {
            type: 'text',
            text: 'At least one of captureMicrophoneAudio or captureSpeakerAudio must be true.',
          },
        ],
        isError: true,
      };
    }

    try {
      const result = await this.audioRecordingService.startRecording({
        sessionId,
        agentId,
        filename,
        captureMicrophoneAudio,
        captureSpeakerAudio,
      });

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              action: 'start_audio_recording',
              success: true,
              recordingId: result.recordingId,
              sessionId: result.sessionId,
              outputPath: result.outputPath,
              speakerAudioPath: result.speakerAudioPath,
              microphoneAudioPath: result.microphoneAudioPath,
              sessionAssetUri: result.sessionAssetUri,
              startTime: result.startTime,
              captureMicrophoneAudio: result.captureMicrophoneAudio,
              captureSpeakerAudio: result.captureSpeakerAudio,
              message: 'Audio recording started.',
            }),
          },
        ],
        isError: false,
        _meta: {
          action: 'start_audio_recording',
          success: true,
          recordingId: result.recordingId,
          sessionId: result.sessionId,
          outputPath: result.outputPath,
          speakerAudioPath: result.speakerAudioPath,
          microphoneAudioPath: result.microphoneAudioPath,
          sessionAssetUri: result.sessionAssetUri,
          startTime: result.startTime,
          captureMicrophoneAudio: result.captureMicrophoneAudio,
          captureSpeakerAudio: result.captureSpeakerAudio,
        },
      };
    } catch (error: any) {
      return {
        content: [{ type: 'text', text: error.message || 'Failed to start audio recording.' }],
        isError: true,
      };
    }
  }

  private async handleEndAudioRecording(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const sessionId = args?.sessionId || context?.sessionId || 'default';
    const agentId = context?.agentId;

    try {
      const result = await this.audioRecordingService.stopRecording(sessionId);
      const sessionAssetUri =
        typeof result.sessionAssetUri === 'string' && result.sessionAssetUri.trim().length > 0
          ? result.sessionAssetUri.trim()
          : undefined;

      // Publish a file live stream so the stream dock renders an audio player.
      if (agentId && sessionAssetUri) {
        const now = Date.now();
        const sanitizeForPath = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, '_');
        const streamId = sanitizeForPath(
          `audio-recording-${result.recordingId}-${path.basename(sessionAssetUri)}-${now.toString(36)}`
        );
        const frame: VisualFrame = { type: 'visual', path: sessionAssetUri, timestamp: now };
        const snapshot: LiveStream = {
          streamId,
          sessionId,
          agentId,
          appId: WELL_KNOWN_APP_IDS.FILE,
          appName: 'Audio Recording',
          windowId: sessionAssetUri,
          windowName: path.basename(result.outputPath || sessionAssetUri),
          timestamp: now,
          updatedAt: now,
          status: 'ended',
          frames: [frame],
        };
        try {
          await this.liveStreamService.publishEvent(agentId, sessionId, snapshot);
          await this.liveStreamService.persistStreamSnapshot({
            agentId,
            sessionId,
            streamId,
            streamType: 'file',
            snapshot,
          });
        } catch (error) {
          console.warn(
            '[SystemToolsProvider] Failed to publish end_audio_recording live stream:',
            error
          );
        }
      }

      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              action: 'end_audio_recording',
              success: true,
              recordingId: result.recordingId,
              sessionId: result.sessionId,
              outputPath: result.outputPath,
              speakerAudioPath: result.speakerAudioPath,
              microphoneAudioPath: result.microphoneAudioPath,
              sessionAssetUri,
              startTime: result.startTime,
              endTime: result.endTime,
              durationSeconds: result.durationSeconds,
              message: 'Audio recording saved.',
            }),
          },
        ],
        isError: false,
        _meta: {
          action: 'end_audio_recording',
          success: true,
          recordingId: result.recordingId,
          sessionId: result.sessionId,
          outputPath: result.outputPath,
          speakerAudioPath: result.speakerAudioPath,
          microphoneAudioPath: result.microphoneAudioPath,
          sessionAssetUri,
          startTime: result.startTime,
          endTime: result.endTime,
          durationSeconds: result.durationSeconds,
        },
      };
    } catch (error: any) {
      return {
        content: [{ type: 'text', text: error.message || 'Failed to stop audio recording.' }],
        isError: true,
      };
    }
  }

  private async handlePlayVideo(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const filePath = args?.path;
    const copyToSession = args?.copy_to_session ?? true; // Default true for video
    const subtitlePath = typeof args?.subtitle_path === 'string' ? args.subtitle_path : undefined;
    const subtitlePaths = Array.isArray(args?.subtitle_paths)
      ? (args.subtitle_paths as unknown[]).filter((p): p is string => typeof p === 'string')
      : [];
    const startTime = typeof args?.start_time === 'number' ? args.start_time : undefined;
    const endTime = typeof args?.end_time === 'number' ? args.end_time : undefined;
    const duration = typeof args?.duration === 'number' ? args.duration : undefined;

    if (!filePath || typeof filePath !== 'string') {
      return {
        content: [{ type: 'text', text: 'path is required' }],
        isError: true,
      };
    }

    const resolveLocalPath = (value: string): string => {
      const trimmed = value.trim();
      if (!trimmed) {
        return value;
      }

      // Convert session-asset URIs to local file paths.
      // Supports:
      // - aglit-ai://session/sessions/{sessionId}/...
      // - aglit-ai-dev://session/sessions/{sessionId}/...
      if (isAnySessionAssetUri(trimmed)) {
        const stripped = stripAnySessionAssetScheme(trimmed);
        if (stripped) {
          const canonicalMatch = stripped.match(/^sessions\/([^/]+)\/(.+)$/);
          if (canonicalMatch) {
            const resolvedSessionId = canonicalMatch[1];
            const rest = canonicalMatch[2];
            const restSegments = rest
              .split('/')
              .filter(Boolean)
              .map(segment => {
                try {
                  return decodeURIComponent(segment);
                } catch {
                  return segment;
                }
              });
            return path.join(
              PathManager.getUserDataPath(),
              'sessions',
              resolvedSessionId,
              ...restSegments
            );
          }
        }
      }

      const sessionAssetsMatch = trimmed.match(/^\/session-assets\/sessions\/([^/]+)\/(.+)$/);
      if (sessionAssetsMatch) {
        const [, resolvedSessionIdRaw, rest] = sessionAssetsMatch;
        const decodeSafe = (segment: string): string => {
          try {
            return decodeURIComponent(segment);
          } catch {
            return segment;
          }
        };
        const restSegments = rest.split('/').filter(Boolean).map(decodeSafe);
        return path.join(
          PathManager.getUserDataPath(),
          'sessions',
          decodeSafe(resolvedSessionIdRaw),
          ...restSegments
        );
      }

      return trimmed;
    };

    // Expand home directory
    const normalizedPath = resolveLocalPath(filePath);
    const expandedPath = normalizedPath.startsWith('~')
      ? path.join(process.env.HOME || '', normalizedPath.slice(1))
      : normalizedPath;

    // Check if file exists
    if (!fs.existsSync(expandedPath)) {
      return {
        content: [{ type: 'text', text: `Video file not found: ${expandedPath}` }],
        isError: true,
      };
    }

    const sessionId = context?.sessionId;
    const agentId = context?.agentId || 'root-agent';
    let sessionAssetUri: string | undefined;
    let subtitleTracks: LiveStreamSubtitleTrack[] | undefined;

    const sanitizeForPath = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, '_');

    const extractLanguageFromFileName = (fileName: string): string | undefined => {
      const name = path.basename(fileName);
      const match = name.match(/\.([a-zA-Z]{2,3}(?:-[a-zA-Z]{2,4})?)\.(srt|vtt)$/i);
      if (match?.[1]) {
        return match[1];
      }
      return undefined;
    };

    const resolveSubtitleCandidates = (): string[] => {
      const unique = new Set<string>();
      const pushPath = (candidate: string | undefined) => {
        if (!candidate || typeof candidate !== 'string') return;
        const trimmed = candidate.trim();
        if (!trimmed) return;
        unique.add(trimmed);
      };

      pushPath(subtitlePath);
      for (const p of subtitlePaths) {
        pushPath(p);
      }

      if (unique.size > 0) {
        return Array.from(unique);
      }

      // Auto-detect sidecar subtitles next to the video:
      // - {videoBase}.vtt / {videoBase}.srt
      // - {videoBase}.{lang}.vtt / {videoBase}.{lang}.srt
      try {
        const parsed = path.parse(expandedPath);
        const dir = parsed.dir || '.';
        const base = parsed.name;
        const direct = [path.join(dir, `${base}.vtt`), path.join(dir, `${base}.srt`)];
        for (const candidate of direct) {
          if (fs.existsSync(candidate)) {
            unique.add(candidate);
          }
        }
        const entries = fs.readdirSync(dir, { withFileTypes: true });
        const pattern = new RegExp(
          `^${base.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}\\..+\\.(vtt|srt)$`,
          'i'
        );
        for (const entry of entries) {
          if (!entry.isFile()) continue;
          if (!pattern.test(entry.name)) continue;
          unique.add(path.join(dir, entry.name));
        }
      } catch {
        // Best-effort only.
      }

      return Array.from(unique);
    };

    // Copy to session folder (default for video to support remote playback)
    if (copyToSession && sessionId) {
      try {
        const userDataDir = PathManager.getUserDataPath();
        const sessionPath = path.join(userDataDir, 'sessions', sessionId);
        const artifactsDir = path.join(sessionPath, 'artifacts');
        fs.mkdirSync(artifactsDir, { recursive: true });

        const filename = path.basename(expandedPath);
        const destPath = path.join(artifactsDir, filename);
        fs.copyFileSync(expandedPath, destPath);

        sessionAssetUri = buildSessionAssetUri(`sessions/${sessionId}/artifacts/${filename}`);

        const subtitleCandidates = resolveSubtitleCandidates();
        const collectedTracks: LiveStreamSubtitleTrack[] = [];
        for (const candidate of subtitleCandidates) {
          const resolvedCandidate = candidate.startsWith('~')
            ? path.join(process.env.HOME || '', candidate.slice(1))
            : candidate;
          const absolute = path.resolve(resolvedCandidate);
          if (!fs.existsSync(absolute)) {
            continue;
          }
          const ext = path.extname(absolute).toLowerCase();
          if (ext !== '.vtt' && ext !== '.srt') {
            continue;
          }
          const subFileName = path.basename(absolute);
          const subDest = path.join(artifactsDir, subFileName);
          try {
            fs.copyFileSync(absolute, subDest);
          } catch {
            // Best-effort.
          }
          const subSessionAssetUri = buildSessionAssetUri(
            `sessions/${sessionId}/artifacts/${subFileName}`
          );
          const language = extractLanguageFromFileName(subFileName);
          collectedTracks.push({
            path: subSessionAssetUri,
            language,
            label: language ? language : undefined,
            kind: 'subtitles',
            default: collectedTracks.length === 0,
          });
        }
        subtitleTracks = collectedTracks.length > 0 ? collectedTracks : undefined;
      } catch (err) {
        console.warn('[SystemToolsProvider] Failed to copy video to session:', err);
      }
    }

    // Emit event to frontend to play the video
    if (sessionId) {
      emitEventToSession(sessionId, {
        type: 'play_media',
        mediaType: 'video',
        path: expandedPath,
        sessionAssetUri,
        subtitleTracks,
        startTime,
        endTime,
        duration,
      });

      // Also publish a file live stream so the in-app stream dock can render a player.
      // This is the canonical UI surface for media playback in sessions.
      if (copyToSession && sessionAssetUri) {
        const now = Date.now();
        const streamId = sanitizeForPath(
          `play-video-${path.basename(expandedPath)}-${now.toString(36)}`
        );
        const frame: VisualFrame = {
          type: 'visual',
          path: sessionAssetUri,
          timestamp: now,
        };
        const snapshot: LiveStream = {
          streamId,
          sessionId,
          agentId,
          appId: WELL_KNOWN_APP_IDS.FILE,
          appName: 'Video',
          windowId: sessionAssetUri,
          windowName: path.basename(expandedPath),
          timestamp: now,
          updatedAt: now,
          status: 'ended',
          frames: [frame],
          subtitleTracks,
        };
        try {
          await this.liveStreamService.publishEvent(agentId, sessionId, snapshot);
          await this.liveStreamService.persistStreamSnapshot({
            agentId,
            sessionId,
            streamId,
            streamType: 'file',
            snapshot,
          });
        } catch (error) {
          console.warn('[SystemToolsProvider] Failed to publish play_video live stream:', error);
        }
      }
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            action: 'play_video',
            success: true,
            path: expandedPath,
            sessionAssetUri,
            subtitleTracks,
            startTime,
            endTime,
            duration,
            message: `Playing video: ${path.basename(expandedPath)}${startTime !== undefined ? ` from ${startTime}s` : ''}`,
          }),
        },
      ],
      isError: false,
      _meta: {
        action: 'play_video',
        success: true,
        path: expandedPath,
        sessionAssetUri,
        subtitleTracks,
        startTime,
        endTime,
        duration,
      },
    };
  }

  private async handleSetChatTitle(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    if (!title) {
      return {
        content: [{ type: 'text', text: 'title is required.' }],
        isError: true,
      };
    }

    const sessionId = context?.sessionId;
    const agentId = context?.agentId;
    if (!sessionId || !agentId) {
      return {
        content: [
          { type: 'text', text: JSON.stringify({ action: 'set_chat_title', success: false }) },
        ],
        isError: true,
      };
    }

    const explicitSessionPath = this.resolveExplicitSessionPathFromContext(context);
    const { sessionPath } = this.ensureSessionPaths(agentId, sessionId, explicitSessionPath);
    const createTask = args.createTask === true;
    let linkedTaskId: string | undefined;
    let linkedTicketId: string | undefined;
    let linkedTicketNumber: number | undefined;
    const sessionConfig = readSessionConfig(sessionPath);
    const sessionWorkspaceId =
      typeof sessionConfig?.workspaceId === 'string' && sessionConfig.workspaceId.trim()
        ? sessionConfig.workspaceId.trim()
        : undefined;
    let workspaceId = sessionWorkspaceId;
    if (!workspaceId) {
      const workspaceScope = await resolveWorkspaceScope(
        container.resolve(FileStorageManager),
        {},
        context
      );
      const contextAgent = await this.agentService.getAgent(agentId).catch(() => null);
      const agentWorkspaceId =
        workspaceScope.workspaceIdSource === 'default'
          ? getAgentWorkspaceId(contextAgent, workspaceScope.defaultWorkspaceId)
          : undefined;
      workspaceId =
        agentWorkspaceId &&
        (!workspaceScope.workspaceId || agentWorkspaceId !== workspaceScope.defaultWorkspaceId)
          ? agentWorkspaceId
          : workspaceScope.workspaceId;
    }
    if (createTask) {
      const taskMetadata = await this.taskService.ensureTaskForChatSession({
        sessionId,
        agentId,
        title,
        workspaceId,
        requestedByEmail:
          typeof sessionConfig?.remoteAuth?.userEmail === 'string'
            ? sessionConfig.remoteAuth.userEmail
            : undefined,
      });
      linkedTaskId = taskMetadata?.taskId;
      linkedTicketId = taskMetadata?.ticketId;
      linkedTicketNumber = taskMetadata?.ticketNumber;
      workspaceId = taskMetadata?.workspaceId ?? workspaceId;
    } else {
      const linkedTask = await this.taskService.resolveTaskBySessionId(sessionId);
      linkedTaskId = linkedTask?.id;
      linkedTicketId = linkedTask?.ticketId;
      linkedTicketNumber = linkedTask?.ticketNumber;
      workspaceId = linkedTask?.workspaceId ?? workspaceId;
    }

    const configPath = path.join(sessionPath, 'session-config.json');
    await writeSessionConfigFile(configPath, {
      ...(sessionConfig ?? {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(linkedTaskId ? { taskId: linkedTaskId } : {}),
      ...(linkedTicketId ? { ticketId: linkedTicketId } : {}),
      ...(linkedTicketNumber ? { ticketNumber: linkedTicketNumber } : {}),
      updatedAt: new Date().toISOString(),
    });

    const existingTitle =
      typeof sessionConfig?.title === 'string' ? sessionConfig.title.trim() : '';
    const alreadyLinked = Boolean(
      linkedTaskId ||
      (typeof sessionConfig?.taskId === 'string' && sessionConfig.taskId.trim()) ||
      (typeof sessionConfig?.ticketId === 'string' && sessionConfig.ticketId.trim())
    );
    const keepExistingTitle =
      Boolean(existingTitle) &&
      (sessionConfig?.titleSource === 'user' ||
        (isContinuationSessionTitle(title) && !isContinuationSessionTitle(existingTitle)) ||
        (!createTask && alreadyLinked && !isContinuationSessionTitle(existingTitle)));
    const appliedTitle = keepExistingTitle
      ? existingTitle
      : ((await updateSessionTitle(sessionPath, title)) ?? title);
    setSessionTitle(sessionId, appliedTitle);
    await this.taskService
      .syncChatSessionTaskMetadata(sessionId, { title: appliedTitle })
      .catch(error => {
        console.warn('[SystemTools] Failed to sync chat task title:', error);
        return null;
      });
    emitEventToSession(sessionId, {
      type: 'session_title_updated',
      title: appliedTitle,
      ...(linkedTaskId ? { taskId: linkedTaskId } : {}),
      ...(linkedTicketId ? { ticketId: linkedTicketId } : {}),
      ...(linkedTicketNumber ? { ticketNumber: linkedTicketNumber } : {}),
      ...(createTask ? { taskListChanged: true } : {}),
      timestamp: new Date().toISOString(),
    });

    const output = {
      action: 'set_chat_title' as const,
      success: true,
      title: appliedTitle,
      createTask,
      ...(linkedTaskId ? { taskId: linkedTaskId } : {}),
      ...(linkedTicketId ? { ticketId: linkedTicketId } : {}),
    };

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(output),
        },
      ],
      isError: false,
      _meta: {
        toolName: 'p1_system',
        result: output,
      },
    };
  }

  private async handleReleaseProvider(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const sessionId = context?.sessionId?.toString();
    if (!sessionId) {
      return this.createErrorResult('release_provider requires an active sessionId.');
    }
    const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
    const release = await releaseProviderInvocationsForSession(sessionId, {
      reason: reason || 'release_provider',
    });
    if (!release.success) {
      return {
        content: [
          { type: 'text', text: JSON.stringify({ action: 'release_provider', ...release }) },
        ],
        isError: true,
        _meta: { result: { action: 'release_provider', ...release } },
      };
    }
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            action: 'release_provider',
            success: true,
            sessionId,
            resumable: true,
            releasedInvocations: release.releasedInvocations,
            message: 'Provider turn released; session and todos remain resumable.',
            ...(reason ? { reason } : {}),
          }),
        },
      ],
      isError: false,
      _meta: {
        result: {
          action: 'release_provider',
          success: true,
          sessionId,
          resumable: true,
          releasedInvocations: release.releasedInvocations,
          message: 'Provider turn released; session and todos remain resumable.',
        },
      },
    };
  }

  private async handleStopSession(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    // For MCP context, delegate to mcpStopSession
    if (context?.sessionId?.startsWith('remote-')) {
      return this.mcpStopSession(args, context);
    }

    const sessionId = args?.sessionId || context?.sessionId;
    if (!sessionId) {
      return {
        content: [{ type: 'text', text: 'sessionId is required' }],
        isError: true,
      };
    }

    const isSelfStop = !args?.sessionId || args.sessionId === context?.sessionId;
    const isTaskAgentSession =
      typeof context?.sessionId === 'string' &&
      (context.sessionId.startsWith('task-') || typeof context.metadata?.taskId === 'string');
    const isAgentToolCall = context?.source === 'mcp_stdio' || context?.source === 'mcp-stdio';
    if (isSelfStop && isTaskAgentSession && isAgentToolCall) {
      return this.createErrorResult(
        'Task agents cannot stop their own durable session. Use p1_system action="release_provider" to clear a stale provider turn while keeping the task resumable.'
      );
    }

    try {
      const cancelledToolExecutions = this.agentService.cancelActiveToolExecutions(
        sessionId,
        'Tool execution cancelled due to session stop',
        context?.id
      );
      // If a tool approval is pending, clear it so the UI can return to idle state.
      const pendingApprovals = this.toolApprovalService.listPendingApprovalsForSession(sessionId);
      if (pendingApprovals.length > 0) {
        const resolvedAt = new Date().toISOString();
        for (const approval of pendingApprovals) {
          this.toolApprovalService.consumePendingApproval(approval.id, {
            status: 'rejected',
            resolvedAt,
            message: 'Session stopped',
          });
        }
        setSessionPendingApproval(sessionId, false);
      }
      try {
        const pendingService = container.resolve(PendingUserMessageService);
        pendingService.cancelWaiters(sessionId);
      } catch {
        // Best-effort only.
      }
      try {
        const agentId = context?.agentId ?? 'root-agent';
        await stopRecordingForSessionFromRegistry(sessionId);
        await this.desktopService.stopRecordingForSession(sessionId);
        await this.desktopService.stopDesktopStreamsForSession(agentId, sessionId);
      } catch {
        // Desktop service may not be available
      }

      const targetAgentId = context?.agentId ?? 'root-agent';
      const { sessionPath } = this.ensureSessionPaths(targetAgentId, sessionId);
      await persistSessionTerminalState(sessionId, 'stopped', { agentId: targetAgentId });
      await updateSessionAgentMode(sessionPath, { autoApproveTools: false });
      setSessionAutoApproveTools(sessionId, false);

      const release = await releaseProviderInvocationsForSession(sessionId, {
        reason: 'stop_session',
      });
      if (!release.success) {
        return {
          content: [{ type: 'text', text: JSON.stringify({ success: false, sessionId, release }) }],
          isError: true,
          _meta: { result: { success: false, sessionId, release } },
        };
      }

      return {
        content: [{ type: 'text', text: JSON.stringify({ success: true, sessionId }) }],
        isError: false,
        _meta: {
          result: {
            success: true,
            sessionId,
            message: 'Session stopped',
            cancelledToolExecutions,
            releasedInvocations: release.releasedInvocations,
          },
        },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to stop session: ${error}` }],
        isError: true,
      };
    }
  }

  private async handleToolApproval(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const { action, toolExecutionId, reason, tool, targetSessionId } = args;
    const manualActionId =
      typeof (args as any)?.manualActionId === 'string' &&
      (args as any).manualActionId.trim().length
        ? (args as any).manualActionId.trim()
        : undefined;

    if (!action || !['approve', 'reject'].includes(action)) {
      return {
        content: [{ type: 'text', text: 'action must be "approve" or "reject"' }],
        isError: true,
      };
    }

    if (!toolExecutionId) {
      return {
        content: [{ type: 'text', text: 'toolExecutionId is required' }],
        isError: true,
      };
    }

    const agentId = context?.agentId || 'root-agent';
    const sessionId = targetSessionId || context?.sessionId;

    try {
      if (action === 'approve') {
        // Remote sessions are already guarded by OAuth + 2FA + signed requests.
        // Keep local desktop approvals gated by Touch ID, but avoid blocking
        // remote/mobile approvals on a local biometric prompt.
        if (context?.isRemoteSession !== true) {
          const approvalLabel =
            (typeof tool?.presentation?.displayName === 'string' &&
            tool.presentation.displayName.trim().length > 0
              ? tool.presentation.displayName.trim()
              : typeof tool?.name === 'string' && tool.name.trim().length > 0
                ? tool.name.trim()
                : 'tool execution') || 'tool execution';
          const approvalSessionKey =
            (typeof sessionId === 'string' && sessionId.trim().length > 0
              ? sessionId.trim()
              : `${agentId}:${toolExecutionId}`) || `${agentId}:${toolExecutionId}`;
          const authResult = await requireBiometricToolApproval({
            cacheKey: approvalSessionKey,
            reason: `Approve ${approvalLabel}`,
            systemSettingsService: this.systemSettingsService,
            cacheTtlMs: 0,
          });
          if (!authResult.success) {
            return {
              content: [
                {
                  type: 'text',
                  text: authResult.error ?? 'Touch ID is required to approve tools.',
                },
              ],
              isError: true,
            };
          }
        }

        const fallbackToolInfo =
          tool && sessionId
            ? {
                toolName: tool.presentation?.resolvedToolId || tool.name || '',
                arguments: tool.arguments || {},
                sessionId,
              }
            : undefined;

        const result = await this.agentService.approvePendingTool(
          agentId,
          toolExecutionId,
          fallbackToolInfo,
          manualActionId
        );

        // Queue TTS confirmation if there's an active voice session with callbacks
        if (sessionId && voiceTTSService.canSpeak(sessionId)) {
          const toolReason =
            typeof tool?.arguments?.x_aglit_ai_tool_reason === 'string' &&
            tool.arguments.x_aglit_ai_tool_reason.trim().length > 0
              ? tool.arguments.x_aglit_ai_tool_reason.trim()
              : null;
          const displayName =
            typeof tool?.presentation?.displayName === 'string' &&
            tool.presentation.displayName.trim().length > 0
              ? tool.presentation.displayName.trim()
              : null;
          const speech =
            toolReason ?? (displayName ? `Running ${displayName}.` : 'Running it now.');
          void voiceTTSService.queueSpeech(sessionId, speech);
        }

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ success: true, action: 'approved', toolExecutionId }),
            },
          ],
          isError: false,
          _meta: { result: { success: true, action: 'approved', toolExecutionId, result } },
        };
      } else {
        const fallbackInfo =
          tool && tool.name && sessionId
            ? {
                fallbackToolInfo: {
                  toolName: tool.name,
                  arguments: tool.arguments ?? {},
                  sessionId,
                },
              }
            : undefined;

        await this.agentService.rejectPendingTool(
          agentId,
          toolExecutionId,
          typeof reason === 'string' ? reason : undefined,
          fallbackInfo
        );

        // Do not emit a hard-coded rejection utterance here.
        // Rejection follow-up speech is handled by the agent flow with user context.

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ success: true, action: 'rejected', toolExecutionId }),
            },
          ],
          isError: false,
          _meta: { result: { success: true, action: 'rejected', toolExecutionId } },
        };
      }
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to ${action} tool: ${error}` }],
        isError: true,
      };
    }
  }

  // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // ENTITY MEMORY HANDLERS
  // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  private async getLearningProposals(): Promise<CallToolResult> {
    try {
      const proposals = this.readLearningProposalsFile();
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({ success: true, proposals }),
          },
        ],
        _meta: { result: { success: true, proposals } },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              success: false,
              proposals: { agents: [], tools: [] },
              error: message,
            }),
          },
        ],
        isError: true,
        _meta: {
          result: { success: false, proposals: { agents: [], tools: [] }, error: message },
        },
      };
    }
  }

  private readLearningProposalsFile(): { agents: any[]; tools: any[]; updatedAt?: string } {
    const proposalsPath = this.getLearningProposalsPath();
    if (!fs.existsSync(proposalsPath)) {
      const empty = { agents: [], tools: [], updatedAt: new Date().toISOString() };
      this.writeLearningProposalsFile(empty);
      return empty;
    }

    const raw = fs.readFileSync(proposalsPath, 'utf8');
    try {
      const parsed = JSON.parse(raw) as { agents?: any[]; tools?: any[]; updatedAt?: string };
      const normalized = {
        agents: Array.isArray(parsed.agents) ? parsed.agents : [],
        tools: Array.isArray(parsed.tools) ? parsed.tools : [],
        updatedAt: parsed.updatedAt,
      };
      return normalized;
    } catch {
      const fallback = { agents: [], tools: [], updatedAt: new Date().toISOString() };
      this.writeLearningProposalsFile(fallback);
      return fallback;
    }
  }

  private writeLearningProposalsFile(data: {
    agents: any[];
    tools: any[];
    updatedAt?: string;
  }): void {
    const proposalsPath = this.getLearningProposalsPath();
    fs.mkdirSync(path.dirname(proposalsPath), { recursive: true });
    fs.writeFileSync(
      proposalsPath,
      JSON.stringify(
        {
          agents: Array.isArray(data.agents) ? data.agents : [],
          tools: Array.isArray(data.tools) ? data.tools : [],
          updatedAt: data.updatedAt,
        },
        null,
        2
      ),
      'utf8'
    );
  }

  private getLearningProposalsPath(): string {
    const baseDir = this.resolveUserDataPath();
    return path.join(baseDir, 'learning', 'proposals.json');
  }

  private resolveUserDataPath(): string {
    return PathManager.getUserDataPath();
  }

  private expandHomeDir(inputPath: string): string {
    if (inputPath.startsWith('~/')) {
      return path.join(os.homedir(), inputPath.slice(2));
    }
    return inputPath;
  }

  private toTrimmedString(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }

  private normalizeMemoryOperations(
    rawMemories: unknown
  ): Array<{ id?: string; content: string; delete?: boolean }> {
    if (!Array.isArray(rawMemories)) {
      return [];
    }

    const normalized: Array<{ id?: string; content: string; delete?: boolean }> = [];
    for (const rawMemory of rawMemories) {
      if (!rawMemory || typeof rawMemory !== 'object') {
        continue;
      }

      const memoryRecord = rawMemory as Record<string, unknown>;
      const id = this.toTrimmedString(memoryRecord.id);
      const content = this.toTrimmedString(memoryRecord.content) ?? '';
      const shouldDelete = memoryRecord.delete === true;

      if (shouldDelete) {
        if (!id) {
          continue;
        }
        normalized.push({ id, content, delete: true });
        continue;
      }

      if (!content) {
        continue;
      }

      normalized.push(id ? { id, content } : { content });
    }

    return normalized;
  }

  private normalizeGlobalMemoryUpdates(rawUpdates: unknown): GlobalMemoryOperation[] {
    return this.normalizeMemoryOperations(rawUpdates);
  }

  private normalizeAppMemoryUpdates(rawUpdates: unknown): AppMemoryUpdate[] {
    if (!Array.isArray(rawUpdates)) {
      return [];
    }

    const normalized: AppMemoryUpdate[] = [];
    for (const rawUpdate of rawUpdates) {
      if (!rawUpdate || typeof rawUpdate !== 'object') {
        continue;
      }
      const updateRecord = rawUpdate as Record<string, unknown>;
      const appId = this.toTrimmedString(updateRecord.appId);
      const memories = this.normalizeMemoryOperations(updateRecord.memories);
      if (!appId || memories.length === 0) {
        continue;
      }
      normalized.push({ appId, memories });
    }
    return normalized;
  }

  private normalizeWebsiteMemoryUpdates(rawUpdates: unknown): WebsiteMemoryUpdate[] {
    if (!Array.isArray(rawUpdates)) {
      return [];
    }

    const normalized: WebsiteMemoryUpdate[] = [];
    for (const rawUpdate of rawUpdates) {
      if (!rawUpdate || typeof rawUpdate !== 'object') {
        continue;
      }
      const updateRecord = rawUpdate as Record<string, unknown>;
      const urlKey = this.toTrimmedString(updateRecord.urlKey);
      const memories = this.normalizeMemoryOperations(updateRecord.memories);
      if (!urlKey || memories.length === 0) {
        continue;
      }
      normalized.push({ urlKey, memories });
    }
    return normalized;
  }

  private resolveHomePersonalizationScopeId(args: Record<string, any>): string {
    const workspaceId =
      typeof args.workspaceId === 'string' && args.workspaceId.trim().length > 0
        ? args.workspaceId.trim()
        : undefined;
    return buildHomePersonalizationScopeId(workspaceId);
  }

  private tokenizeMemoryQuery(query: string): string[] {
    return query
      .toLowerCase()
      .split(/[^a-z0-9]+/g)
      .map(token => token.trim())
      .filter(token => token.length > 2 && !MEMORY_SEARCH_STOPWORDS.has(token));
  }

  private scoreMemoryCandidate(
    queryLower: string,
    queryTokens: string[],
    content: string,
    secondaryText?: string,
    updatedAt?: string
  ): number {
    const haystack = `${content} ${secondaryText || ''}`.toLowerCase();
    if (!haystack.trim()) {
      return 0;
    }

    const hasExactQuery = haystack.includes(queryLower);
    let score = 0;
    if (hasExactQuery) {
      score += 5;
    }
    let tokenMatches = 0;
    for (const token of queryTokens) {
      if (haystack.includes(token)) {
        score += 1;
        tokenMatches += 1;
      }
    }

    const minimumTokenMatches = queryTokens.length <= 2 ? 1 : 2;
    if (!hasExactQuery && tokenMatches < minimumTokenMatches) {
      return 0;
    }

    if (score === 0) {
      return 0;
    }

    let recencyBoost = 0;
    if (updatedAt) {
      const timestamp = new Date(updatedAt).getTime();
      if (Number.isFinite(timestamp)) {
        const ageDays = Math.max(0, (Date.now() - timestamp) / (1000 * 60 * 60 * 24));
        recencyBoost = Math.max(0, 1 - Math.min(ageDays, 365) / 365);
      }
    }

    return score + recencyBoost * 0.25;
  }

  private getMemorySemanticService(): SemanticMatchingService {
    if (!this.memorySemanticService) {
      this.memorySemanticService = new SemanticMatchingService();
    }
    return this.memorySemanticService;
  }

  private async applySemanticRerank(
    query: string,
    results: MemorySearchResultEntry[],
    limit: number
  ): Promise<void> {
    if (results.length === 0) {
      return;
    }

    const candidateCount = Math.min(Math.max(limit * 4, 20), 80, results.length);
    const service = this.getMemorySemanticService();
    const candidates = results.slice(0, candidateCount);

    try {
      const semanticScores = await Promise.all(
        candidates.map(entry => service.scoreSemanticSimilarity(query, entry.content))
      );

      for (let i = 0; i < candidates.length; i++) {
        const entry = candidates[i];
        const semantic = Number.isFinite(semanticScores[i]) ? semanticScores[i] : 0;
        entry.semanticScore = semantic;
        entry.lexicalScore = entry.score;
        // Preserve lexical precision while boosting semantically close results.
        entry.score = entry.score + Math.max(0, semantic) * 1.75;
      }
    } catch (error) {
      console.warn('[SystemTools] Semantic rerank failed, falling back to lexical ranking:', error);
    }
  }

  private async searchMemories(args: Record<string, any>): Promise<CallToolResult> {
    const agentId = this.toTrimmedString(args.agentId);
    const query = this.toTrimmedString(args.query);
    if (!agentId) {
      return {
        content: [{ type: 'text', text: 'agentId is required for memory search' }],
        isError: true,
      };
    }
    if (!query) {
      return {
        content: [{ type: 'text', text: 'query is required for memory search' }],
        isError: true,
      };
    }

    const sourceFilterRaw = this.toTrimmedString(args.type)?.toLowerCase() || 'all';
    const validSources = new Set(['all', 'app', 'website', 'global', 'session']);
    if (!validSources.has(sourceFilterRaw)) {
      return {
        content: [
          {
            type: 'text',
            text: 'type must be one of: all, app, website, global, session',
          },
        ],
        isError: true,
      };
    }

    const parsedLimit =
      typeof args.limit === 'number'
        ? args.limit
        : typeof args.limit === 'string'
          ? Number.parseInt(args.limit, 10)
          : NaN;
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(Math.max(Math.trunc(parsedLimit), 1), 100)
        : 20;
    const includeSessions = args.includeSessions !== false;
    const semanticRerank = args.semanticRerank !== false;
    const queryLower = query.toLowerCase();
    const queryTokens = this.tokenizeMemoryQuery(query);
    const results: MemorySearchResultEntry[] = [];
    const semanticOnlyCandidates: MemorySearchResultEntry[] = [];
    const maxSemanticCandidates = Math.min(Math.max(limit * 8, 80), 300);
    const addCandidate = (entry: MemorySearchResultEntry): void => {
      if ((entry.lexicalScore ?? entry.score) > 0) {
        results.push(entry);
        return;
      }
      if (semanticRerank && semanticOnlyCandidates.length < maxSemanticCandidates) {
        semanticOnlyCandidates.push(entry);
      }
    };

    if (sourceFilterRaw === 'all' || sourceFilterRaw === 'global') {
      const globalMemoryText = await readAgentMemories(agentId).catch(() => null);
      if (globalMemoryText) {
        const lines = globalMemoryText
          .split('\n')
          .map(line => line.trim().replace(/^[-*]\s+/, ''))
          .filter(Boolean);
        for (const line of lines) {
          const score = this.scoreMemoryCandidate(queryLower, queryTokens, line, 'global memory');
          addCandidate({ source: 'global', content: line, score, lexicalScore: score });
        }
      }
    }

    if (sourceFilterRaw === 'all' || sourceFilterRaw === 'app') {
      const appMemories = await appMemoryService.getAllAppMemories(agentId).catch(() => ({}));
      for (const [appId, entries] of Object.entries(appMemories)) {
        for (const memory of entries as EntityMemory[]) {
          const score = this.scoreMemoryCandidate(
            queryLower,
            queryTokens,
            memory.content,
            appId,
            memory.updatedAt
          );
          addCandidate({
            source: 'app',
            entityId: appId,
            memoryId: memory.id,
            content: memory.content,
            updatedAt: memory.updatedAt,
            score,
            lexicalScore: score,
          });
        }
      }
    }

    if (sourceFilterRaw === 'all' || sourceFilterRaw === 'website') {
      const websiteMemories = await websiteMemoryService
        .getAllWebsiteMemories(agentId)
        .catch(() => ({}));
      for (const [urlKey, entries] of Object.entries(websiteMemories)) {
        for (const memory of entries as EntityMemory[]) {
          const score = this.scoreMemoryCandidate(
            queryLower,
            queryTokens,
            memory.content,
            urlKey,
            memory.updatedAt
          );
          addCandidate({
            source: 'website',
            entityId: urlKey,
            memoryId: memory.id,
            content: memory.content,
            updatedAt: memory.updatedAt,
            score,
            lexicalScore: score,
          });
        }
      }
    }

    if (includeSessions && (sourceFilterRaw === 'all' || sourceFilterRaw === 'session')) {
      const sessionMatches = await this.conversationSearchService.search(
        query,
        Math.min(limit * 3, 100)
      );
      for (const match of sessionMatches) {
        if (match.agentId !== agentId) {
          continue;
        }
        const cleanSnippet = (match.snippet || '').replace(/<[^>]+>/g, '').trim();
        const score =
          this.scoreMemoryCandidate(
            queryLower,
            queryTokens,
            cleanSnippet || match.title,
            match.title,
            match.lastActivity.toISOString()
          ) + 0.25;
        addCandidate({
          source: 'session',
          sessionId: match.sessionId,
          title: match.title,
          snippet: cleanSnippet,
          content: cleanSnippet || match.title,
          updatedAt: match.lastActivity.toISOString(),
          score,
          lexicalScore: score,
        });
      }
    }

    if (semanticRerank) {
      if (semanticOnlyCandidates.length > 0) {
        results.push(...semanticOnlyCandidates);
      }
      await this.applySemanticRerank(query, results, limit);
    }

    const filteredResults = semanticRerank
      ? results.filter(entry => {
          const lexical = entry.lexicalScore ?? entry.score;
          if (lexical > 0) {
            return true;
          }
          const semantic = entry.semanticScore;
          return typeof semantic === 'number' && semantic >= MEMORY_SEMANTIC_ONLY_THRESHOLD;
        })
      : results;

    filteredResults.sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      const aTs = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
      const bTs = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
      return bTs - aTs;
    });

    const sliced = filteredResults.slice(0, limit);
    const data = {
      success: true,
      operation: 'searched',
      agentId,
      query,
      source: sourceFilterRaw,
      count: sliced.length,
      results: sliced,
    };
    return {
      content: [{ type: 'text', text: JSON.stringify(data) }],
      _meta: { result: data },
    };
  }

  private async handleAppMemoryAction(args: Record<string, any>): Promise<CallToolResult> {
    switch (args?.action) {
      case 'list':
        return this.listAppMemories(args);
      case 'get':
        return this.getAppMemories(args);
      case 'create':
        return this.createAppMemory(args);
      case 'update':
        return this.updateAppMemory(args);
      case 'delete':
        return this.deleteAppMemory(args);
      default:
        return {
          content: [
            {
              type: 'text',
              text: 'action must be one of: list, get, create, update, delete',
            },
          ],
          isError: true,
        };
    }
  }

  private async handleWebsiteMemoryAction(args: Record<string, any>): Promise<CallToolResult> {
    switch (args?.action) {
      case 'list':
        return this.listWebsiteMemories(args);
      case 'get':
        return this.getWebsiteMemories(args);
      case 'create':
        return this.createWebsiteMemory(args);
      case 'update':
        return this.updateWebsiteMemory(args);
      case 'delete':
        return this.deleteWebsiteMemory(args);
      default:
        return {
          content: [
            {
              type: 'text',
              text: 'action must be one of: list, get, create, update, delete',
            },
          ],
          isError: true,
        };
    }
  }

  private async listAppMemories(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, appId } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (appId) {
        const memories = await appMemoryService.getAppMemories(agentId, appId);
        const data = {
          success: true,
          operation: 'listed',
          memories: { [appId]: memories },
          total: memories.length,
        };
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(data),
            },
          ],
          _meta: { result: data },
        };
      }
      const allMemories = await appMemoryService.getAllAppMemories(agentId);
      const total = Object.values(allMemories).reduce((sum, arr) => sum + arr.length, 0);
      const data = { success: true, operation: 'listed', memories: allMemories, total };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to list app memories: ${error}` }],
        isError: true,
      };
    }
  }

  private async getAppMemories(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, appId } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!appId) {
        return {
          content: [{ type: 'text', text: 'appId is required' }],
          isError: true,
        };
      }
      const memories = await appMemoryService.getAppMemories(agentId, appId);
      const data = { success: true, operation: 'retrieved', appId, memories };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to get app memories: ${error}` }],
        isError: true,
      };
    }
  }

  private async createAppMemory(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, appId, content } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!appId || !content) {
        return {
          content: [{ type: 'text', text: 'appId and content are required' }],
          isError: true,
        };
      }
      const memory = await appMemoryService.createAppMemory(agentId, appId, content);
      const data = { success: true, operation: 'created', memory };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to create app memory: ${error}` }],
        isError: true,
      };
    }
  }

  private async updateAppMemory(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, appId, memoryId, content } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!appId || !memoryId || !content) {
        return {
          content: [{ type: 'text', text: 'appId, memoryId, and content are required' }],
          isError: true,
        };
      }
      const memory = await appMemoryService.updateAppMemory(agentId, appId, memoryId, content);
      const data = { success: !!memory, operation: 'updated', memory };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to update app memory: ${error}` }],
        isError: true,
      };
    }
  }

  private async deleteAppMemory(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, appId, memoryId } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!appId || !memoryId) {
        return {
          content: [{ type: 'text', text: 'appId and memoryId are required' }],
          isError: true,
        };
      }
      const success = await appMemoryService.deleteAppMemory(agentId, appId, memoryId);
      const data = { success, operation: 'deleted' };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to delete app memory: ${error}` }],
        isError: true,
      };
    }
  }

  private async listWebsiteMemories(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, domain } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (domain) {
        const memories = await websiteMemoryService.getWebsiteMemories(agentId, domain);
        const data = {
          success: true,
          operation: 'listed',
          memories: { [domain]: memories },
          total: memories.length,
        };
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(data),
            },
          ],
          _meta: { result: data },
        };
      }
      const allMemories = await websiteMemoryService.getAllWebsiteMemories(agentId);
      const total = Object.values(allMemories).reduce((sum, arr) => sum + arr.length, 0);
      const data = { success: true, operation: 'listed', memories: allMemories, total };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to list website memories: ${error}` }],
        isError: true,
      };
    }
  }

  private async getWebsiteMemories(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, domain } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!domain) {
        return {
          content: [{ type: 'text', text: 'domain is required' }],
          isError: true,
        };
      }
      const memories = await websiteMemoryService.getWebsiteMemories(agentId, domain);
      const data = { success: true, operation: 'retrieved', domain, memories };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to get website memories: ${error}` }],
        isError: true,
      };
    }
  }

  private async createWebsiteMemory(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, domain, content } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!domain || !content) {
        return {
          content: [{ type: 'text', text: 'domain and content are required' }],
          isError: true,
        };
      }
      const memory = await websiteMemoryService.createWebsiteMemory(agentId, domain, content);
      const data = { success: true, operation: 'created', memory };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to create website memory: ${error}` }],
        isError: true,
      };
    }
  }

  private async updateWebsiteMemory(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, domain, memoryId, content } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!domain || !memoryId || !content) {
        return {
          content: [{ type: 'text', text: 'domain, memoryId, and content are required' }],
          isError: true,
        };
      }
      const memory = await websiteMemoryService.updateWebsiteMemory(
        agentId,
        domain,
        memoryId,
        content
      );
      const data = { success: !!memory, operation: 'updated', memory };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to update website memory: ${error}` }],
        isError: true,
      };
    }
  }

  private async deleteWebsiteMemory(args: Record<string, any>): Promise<CallToolResult> {
    try {
      const { agentId, domain, memoryId } = args;
      if (!agentId) {
        return {
          content: [{ type: 'text', text: 'agentId is required' }],
          isError: true,
        };
      }
      if (!domain || !memoryId) {
        return {
          content: [{ type: 'text', text: 'domain and memoryId are required' }],
          isError: true,
        };
      }
      const success = await websiteMemoryService.deleteWebsiteMemory(agentId, domain, memoryId);
      const data = { success, operation: 'deleted' };
      return {
        content: [{ type: 'text', text: JSON.stringify(data) }],
        _meta: { result: data },
      };
    } catch (error) {
      return {
        content: [{ type: 'text', text: `Failed to delete website memory: ${error}` }],
        isError: true,
      };
    }
  }

  private async postSlackRelayMessage(
    sessionId: string | undefined,
    markdownMessage: string
  ): Promise<void> {
    if (!sessionId || !markdownMessage.trim()) {
      return;
    }

    try {
      const slackRelayService = container.resolve(TaskSlackRelayService);
      const result = await slackRelayService.postSessionMessage(sessionId, markdownMessage);
      if (!result.sent && result.reason && result.reason !== 'no_target') {
        console.warn(
          `[SystemTools] Failed to post Slack relay message for session ${sessionId}: ${result.reason}${result.error ? ` (${result.error})` : ''}`
        );
      }
    } catch (error) {
      console.warn(`[SystemTools] Slack relay post failed for session ${sessionId}:`, error);
    }
  }

  private async runBoundedRespondToUserRelay(
    relayName: string,
    sessionId: string | undefined,
    operation: () => Promise<void>
  ): Promise<void> {
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const operationPromise = operation().catch(error => {
      console.warn(
        `[SystemTools] ${relayName} relay failed for session ${sessionId ?? 'unknown'}:`,
        error
      );
    });
    const timeoutPromise = new Promise<void>(resolve => {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        console.warn(
          `[SystemTools] ${relayName} relay timed out after ${RESPOND_TO_USER_RELAY_TIMEOUT_MS}ms for session ${sessionId ?? 'unknown'}`
        );
        resolve();
      }, RESPOND_TO_USER_RELAY_TIMEOUT_MS);
      timeoutHandle.unref?.();
    });

    try {
      await Promise.race([operationPromise, timeoutPromise]);
    } finally {
      if (!timedOut && timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  private async resolveRespondToUserProofImage(options: {
    targetAgentId: string;
    sessionId: string;
    explicitProofImageAssetUri: string;
    proofBoundingBox?: NormalizedProofBoundingBox;
  }): Promise<{ path?: string; url?: string }> {
    const { targetAgentId, sessionId, explicitProofImageAssetUri, proofBoundingBox } = options;

    try {
      const parseSessionAssetPath = (
        rawPath: string
      ): { agentId: string; sessionId: string; restOfPath: string } | null => {
        if (!rawPath || typeof rawPath !== 'string') {
          return null;
        }

        const decodeSegment = (value: string): string => {
          try {
            return decodeURIComponent(value);
          } catch {
            return value;
          }
        };

        const parseSessionAssetsSegment = (
          candidatePath: string
        ): { agentId: string; sessionId: string; restOfPath: string } | null => {
          const normalizedPath = candidatePath.replace(/\\/g, '/');
          const match = normalizedPath.match(/(?:^|\/)session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
          if (!match) {
            return null;
          }
          const [, rawAgentId, rawSessionId, rawRestOfPath] = match;
          const restSegments = rawRestOfPath
            .split('/')
            .filter(segment => segment.length > 0)
            .map(segment => decodeSegment(segment));
          if (restSegments.length === 0) {
            return null;
          }
          return {
            agentId: decodeSegment(rawAgentId),
            sessionId: decodeSegment(rawSessionId),
            restOfPath: restSegments.join('/'),
          };
        };

        if (isAnySessionAssetUri(rawPath)) {
          const withoutScheme = stripAnySessionAssetScheme(rawPath);
          if (withoutScheme) {
            const uriMatch = withoutScheme.match(/^agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/);
            if (uriMatch) {
              const [, rawAgentId, rawSessionId, rawRestOfPath] = uriMatch;
              const restSegments = rawRestOfPath
                .split('/')
                .filter(segment => segment.length > 0)
                .map(segment => decodeSegment(segment));
              if (restSegments.length === 0) {
                return null;
              }
              return {
                agentId: decodeSegment(rawAgentId),
                sessionId: decodeSegment(rawSessionId),
                restOfPath: restSegments.join('/'),
              };
            }
          }
        }

        const withoutFragment = rawPath.split('#', 1)[0] ?? rawPath;
        const withoutQuery = withoutFragment.split('?', 1)[0] ?? withoutFragment;
        const directSessionAssetPath = parseSessionAssetsSegment(withoutQuery);
        if (directSessionAssetPath) {
          return directSessionAssetPath;
        }

        try {
          const parsedUrl = new URL(rawPath);
          const parsedSessionAssetPath = parseSessionAssetsSegment(parsedUrl.pathname);
          if (parsedSessionAssetPath) {
            return parsedSessionAssetPath;
          }
        } catch {
          // Not a URL - continue.
        }

        const normalizedPath = withoutQuery.replace(/\\/g, '/');
        const absoluteMatch = normalizedPath.match(/\/agents\/([^/]+)\/sessions\/([^/]+)\/(.+)$/);
        if (absoluteMatch) {
          const [, rawAgentId, rawSessionId, rawRestOfPath] = absoluteMatch;
          const restSegments = rawRestOfPath
            .split('/')
            .filter(segment => segment.length > 0)
            .map(segment => decodeSegment(segment));
          if (restSegments.length === 0) {
            return null;
          }
          return {
            agentId: decodeSegment(rawAgentId),
            sessionId: decodeSegment(rawSessionId),
            restOfPath: restSegments.join('/'),
          };
        }

        const globalSessionMatch = normalizedPath.match(/\/sessions\/([^/]+)\/(.+)$/);
        if (globalSessionMatch) {
          const [, rawSessionId, rawRestOfPath] = globalSessionMatch;
          const restSegments = rawRestOfPath
            .split('/')
            .filter(segment => segment.length > 0)
            .map(segment => decodeSegment(segment));
          if (restSegments.length > 0) {
            return {
              agentId: 'sessions',
              sessionId: decodeSegment(rawSessionId),
              restOfPath: restSegments.join('/'),
            };
          }
        }

        return null;
      };

      // Validate the exact scoped image directly; completion does not depend on tool-use history.
      const selectedFramePath = explicitProofImageAssetUri;

      if (selectedFramePath) {
        let parsedPath = parseSessionAssetPath(selectedFramePath);
        if (parsedPath) {
          let { agentId, sessionId: proofSessionId, restOfPath } = parsedPath;
          if (
            proofSessionId !== sessionId ||
            (agentId !== targetAgentId && agentId !== 'sessions')
          ) {
            console.warn('[SystemTools] Rejecting proof image outside the active agent session');
            return {};
          }
          let proofImagePath =
            agentId === 'sessions'
              ? path.join(PathManager.getUserDataPath(), 'sessions', proofSessionId, restOfPath)
              : path.join(
                  PathManager.getUserDataPath(),
                  'agents',
                  agentId,
                  'sessions',
                  proofSessionId,
                  restOfPath
                );
          console.log(`[SystemTools] Found proof image path: ${proofImagePath}`);

          if (!fs.existsSync(proofImagePath) && agentId !== 'sessions') {
            const globalSessionProofPath = path.join(
              PathManager.getUserDataPath(),
              'sessions',
              proofSessionId,
              restOfPath
            );
            if (fs.existsSync(globalSessionProofPath)) {
              // Some shared-session producers historically emitted an agent-scoped
              // alias even though the asset lived in global session storage. The UI
              // can resolve that alias, but notification relays require the canonical
              // physical scope to encrypt and attach the exact image.
              agentId = 'sessions';
              proofImagePath = globalSessionProofPath;
            }
          }
          if (!fs.existsSync(proofImagePath)) {
            console.warn(`[SystemTools] Proof image file not found: ${proofImagePath}`);
            return {};
          }

          try {
            if (await isEffectivelyBlackProofImage(proofImagePath)) {
              console.warn(
                `[SystemTools] Rejecting effectively black proof image: ${proofImagePath}`
              );
              return {};
            }
          } catch (error) {
            console.warn(
              `[SystemTools] Failed to inspect proof image quality: ${proofImagePath}`,
              error
            );
            return {};
          }

          if (proofBoundingBox) {
            try {
              const proofSessionPath =
                agentId === 'sessions'
                  ? path.join(PathManager.getUserDataPath(), 'sessions', proofSessionId)
                  : path.join(
                      PathManager.getUserDataPath(),
                      'agents',
                      agentId,
                      'sessions',
                      proofSessionId
                    );
              proofImagePath = await cropProofImage({
                sourcePath: proofImagePath,
                sessionPath: proofSessionPath,
                boundingBox: proofBoundingBox,
              });
              parsedPath = parseSessionAssetPath(proofImagePath);
              if (!parsedPath) {
                console.warn(
                  `[SystemTools] Could not scope cropped proof image: ${proofImagePath}`
                );
                return {};
              }
              ({ agentId, sessionId: proofSessionId, restOfPath } = parsedPath);
              console.log(
                `[SystemTools] Cropped proof image to requested bounding box: ${proofImagePath}`
              );
            } catch (error) {
              console.warn(
                '[SystemTools] Failed to crop proof image to requested bounding box:',
                error
              );
              return {};
            }
          }

          const encodedRestPath = restOfPath
            .split('/')
            .filter(segment => segment.length > 0)
            .map(segment => encodeURIComponent(segment))
            .join('/');
          // Preserve the canonical agent/session scope so the push service can
          // encrypt and serve this proof through the stable remote-access route.
          const proofImageUrl = `/session-assets/${encodeURIComponent(agentId)}/${encodeURIComponent(proofSessionId)}/${encodedRestPath}`;
          console.log(`[SystemTools] Found proof image URL: ${proofImageUrl}`);

          return { path: proofImagePath, url: proofImageUrl };
        }

        console.warn(
          `[SystemTools] Could not parse proof frame path for respond_to_user: ${selectedFramePath}`
        );
      }
    } catch (proofError) {
      console.warn('[SystemTools] Failed to extract proof image URL:', proofError);
    }

    return {};
  }

  private buildEmailRelayAttachmentsWithProof(
    attachments: EmailRelayAttachment[],
    proofImagePath?: string
  ): EmailRelayAttachment[] {
    if (!proofImagePath) {
      return attachments;
    }

    const hasVisualFileAttachment = attachments.some(attachment => {
      const mimeType = String(attachment.mimeType ?? '')
        .trim()
        .toLowerCase();
      if (mimeType.startsWith('image/')) {
        return true;
      }
      const localPath = typeof attachment.localPath === 'string' ? attachment.localPath.trim() : '';
      const name = typeof attachment.name === 'string' ? attachment.name.trim() : '';
      const ext = path.extname(localPath || name).toLowerCase();
      return ['.png', '.jpg', '.jpeg', '.gif', '.webp'].includes(ext);
    });
    if (hasVisualFileAttachment) {
      return attachments;
    }

    const resolvedProofPath = path.resolve(proofImagePath);
    if (
      attachments.some(
        attachment =>
          typeof attachment.localPath === 'string' &&
          path.resolve(attachment.localPath) === resolvedProofPath
      )
    ) {
      return attachments;
    }

    try {
      const stats = fs.statSync(resolvedProofPath);
      if (!stats.isFile()) {
        return attachments;
      }

      const ext = path.extname(resolvedProofPath).toLowerCase();
      const mimeType =
        ext === '.jpg' || ext === '.jpeg'
          ? 'image/jpeg'
          : ext === '.gif'
            ? 'image/gif'
            : ext === '.webp'
              ? 'image/webp'
              : 'image/png';

      return [
        ...attachments,
        {
          name: `Proof screenshot${ext || '.png'}`,
          mimeType,
          size: stats.size,
          localPath: resolvedProofPath,
        },
      ];
    } catch (error) {
      console.warn(`[SystemTools] Failed to attach proof image to email relay:`, error);
      return attachments;
    }
  }

  private async postEmailRelayMessage(
    sessionId: string | undefined,
    markdownMessage: string,
    options?: {
      agentId?: string;
      agentName?: string;
      attachments?: EmailRelayAttachment[];
      examplePhrases?: Array<{ phrase?: string } | string>;
      followUpSuggestions?: string[];
      auditLinkLabel?: string;
    }
  ): Promise<void> {
    if (!sessionId || !markdownMessage.trim()) {
      return;
    }

    try {
      const emailRelayService = container.resolve(TaskEmailRelayService);
      let resolvedAgentName =
        typeof options?.agentName === 'string' ? options.agentName.trim() : '';
      let resolvedExamplePhrases = Array.isArray(options?.examplePhrases)
        ? options.examplePhrases
        : [];
      if (
        !resolvedAgentName &&
        typeof options?.agentId === 'string' &&
        options.agentId.trim().length > 0
      ) {
        try {
          const agentManagementService = container.resolve(AgentManagementService);
          const agent = await agentManagementService.getAgent(options.agentId.trim());
          resolvedAgentName = agent?.name?.trim() || options.agentId.trim();
          if (resolvedExamplePhrases.length === 0 && Array.isArray(agent?.examplePhrases)) {
            resolvedExamplePhrases = agent.examplePhrases;
          }
        } catch {
          resolvedAgentName = options.agentId.trim();
        }
      }
      const mergedExamplePhrases = Array.from(
        new Set(
          [
            ...(Array.isArray(options?.followUpSuggestions) ? options.followUpSuggestions : []),
            ...resolvedExamplePhrases
              .map(entry => {
                if (typeof entry === 'string') {
                  return entry.trim();
                }
                return typeof entry?.phrase === 'string' ? entry.phrase.trim() : '';
              })
              .filter(Boolean),
          ]
            .map(entry => entry.trim())
            .filter(Boolean)
        )
      );
      const workspaceLink =
        typeof options?.agentId === 'string' && options.agentId.trim().length > 0
          ? await emailRelayService.createWorkspaceLink(options.agentId).catch(() => null)
          : null;
      const auditLink =
        typeof options?.agentId === 'string' && options.agentId.trim().length > 0
          ? await emailRelayService
              .createAuditLink(options.agentId, sessionId, { workspaceUrl: workspaceLink })
              .catch(() => null)
          : null;
      const result = await emailRelayService.postSessionMessage(sessionId, markdownMessage, {
        attachments: options?.attachments,
        auditLink,
        auditLinkLabel: options?.auditLinkLabel,
        agentName: resolvedAgentName || undefined,
        examplePhrases: mergedExamplePhrases,
        workspaceLink,
      });
      if (!result.sent && result.reason && result.reason !== 'no_target') {
        console.warn(
          `[SystemTools] Failed to post email relay message for session ${sessionId}: ${result.reason}${result.error ? ` (${result.error})` : ''}`
        );
      }
    } catch (error) {
      console.warn(`[SystemTools] Email relay post failed for session ${sessionId}:`, error);
    }
  }

  private buildEmailRelaySpeakText(text: string): string | null {
    if (typeof text !== 'string') {
      return null;
    }

    let normalized = text.trim();
    if (!normalized) {
      return null;
    }

    normalized = normalized.replace(
      /\$\{(\w+):(\w+)(?::([^}|]+))?(?:\s*\|\|\s*['"][^"']+['"])?\}/g,
      ''
    );
    normalized = normalized.replace(/```[\s\S]*?```/g, ' ');
    normalized = normalized.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
    normalized = normalized.replace(/\*\*([^*]+)\*\*/g, '$1');
    normalized = normalized.replace(/\*([^*]+)\*/g, '$1');
    normalized = normalized.replace(/_([^_]+)_/g, '$1');
    normalized = normalized.replace(/`([^`]+)`/g, '$1');
    normalized = normalized.replace(/^\s*#{1,6}\s+/gm, '');
    normalized = normalized.replace(/^\s*[-*]\s+/gm, '');
    normalized = normalized.replace(/^\s*\d+\.\s+/gm, '');
    normalized = normalized.replace(/\s+/g, ' ').trim();
    if (!normalized) {
      return null;
    }

    const firstSentenceMatch = normalized.match(/[^.!?]+[.!?]/);
    const candidate = firstSentenceMatch?.[0]?.trim() || normalized;
    if (candidate.length <= 220) {
      return candidate;
    }
    return `${candidate.slice(0, 217).trimEnd()}...`;
  }

  private async maybeSpeakEmailRelayMessage(
    sessionId: string | undefined,
    speechText: string,
    context?: ToolExecutionContext
  ): Promise<void> {
    const trimmedSessionId = typeof sessionId === 'string' ? sessionId.trim() : '';
    if (!trimmedSessionId) {
      return;
    }

    const speakText = this.buildEmailRelaySpeakText(speechText);
    if (!speakText) {
      return;
    }

    try {
      const emailRelayService = container.resolve(TaskEmailRelayService);
      if (!emailRelayService.getSessionRelayTarget(trimmedSessionId)) {
        return;
      }
    } catch {
      return;
    }

    if (!context?.agentId || !context?.sessionId) {
      return;
    }

    try {
      const sessionPath = path.join(
        PathManager.getUserDataPath(),
        'agents',
        context.agentId,
        'sessions',
        context.sessionId
      );
      const sessionConfig = readSessionConfig(sessionPath);
      if (sessionConfig?.voiceMode !== true) {
        return;
      }
    } catch (error) {
      console.warn(
        '[SystemTools] Failed to confirm session voice mode before speech generation:',
        error
      );
      return;
    }

    try {
      await this.avatarTool.execute(
        {
          action: 'speak',
          text: speakText,
        },
        {
          ...(context ?? {}),
          id: `${context?.id ?? 'system'}:email_relay_speak`,
          sessionId: trimmedSessionId,
        }
      );
    } catch (error) {
      console.warn(
        `[SystemTools] Email relay speak failed for session ${trimmedSessionId}:`,
        error
      );
    }
  }

  private normalizeRespondToUserAttachments(
    attachmentsInput: unknown,
    context?: ToolExecutionContext
  ): {
    uiAttachments: SessionMessageAttachment[];
    emailAttachments: EmailRelayAttachment[];
    error?: string;
  } {
    if (typeof attachmentsInput === 'undefined') {
      return { uiAttachments: [], emailAttachments: [] };
    }
    if (!Array.isArray(attachmentsInput)) {
      return {
        uiAttachments: [],
        emailAttachments: [],
        error:
          'attachments must be an array of objects with either a local path or a URL when calling respond_to_user.',
      };
    }

    const sessionId =
      typeof context?.sessionId === 'string' && context.sessionId.trim().length > 0
        ? context.sessionId.trim()
        : null;
    const agentId =
      typeof context?.agentId === 'string' && context.agentId.trim().length > 0
        ? context.agentId.trim()
        : null;
    const uiAttachments: SessionMessageAttachment[] = [];
    const emailAttachments: EmailRelayAttachment[] = [];
    const normalizeRenderAs = (
      value: RespondToUserAttachmentInput['renderAs']
    ): SessionMessageAttachment['renderAs'] | undefined => {
      return value === 'image' ||
        value === 'audio' ||
        value === 'video' ||
        value === 'html' ||
        value === 'model3d' ||
        value === 'file'
        ? value
        : undefined;
    };

    const resolveAttachmentName = (attachment: RespondToUserAttachmentInput): string => {
      const explicitName =
        (typeof attachment.name === 'string' && attachment.name.trim()) ||
        (typeof attachment.label === 'string' && attachment.label.trim());
      if (explicitName) {
        return explicitName;
      }

      if (typeof attachment.path === 'string' && attachment.path.trim()) {
        return path.basename(attachment.path.trim());
      }

      if (typeof attachment.url === 'string' && attachment.url.trim()) {
        try {
          const parsed = new URL(attachment.url.trim());
          const fileName = path.basename(parsed.pathname);
          return fileName || parsed.hostname || 'link';
        } catch {
          return attachment.url.trim();
        }
      }

      return 'attachment';
    };

    for (let index = 0; index < attachmentsInput.length; index += 1) {
      const rawAttachment = attachmentsInput[index];
      if (!rawAttachment || typeof rawAttachment !== 'object' || Array.isArray(rawAttachment)) {
        return {
          uiAttachments: [],
          emailAttachments: [],
          error: `Attachment ${index + 1} must be an object.`,
        };
      }

      const attachment = rawAttachment as RespondToUserAttachmentInput;
      const rawPath =
        typeof attachment.path === 'string' && attachment.path.trim().length > 0
          ? attachment.path.trim()
          : '';
      const rawUrl =
        typeof attachment.url === 'string' && attachment.url.trim().length > 0
          ? attachment.url.trim()
          : '';
      if (!rawPath && !rawUrl) {
        return {
          uiAttachments: [],
          emailAttachments: [],
          error: `Attachment ${index + 1} must include either path or url.`,
        };
      }

      const name = resolveAttachmentName(attachment);
      const mimeType =
        typeof attachment.mimeType === 'string' && attachment.mimeType.trim().length > 0
          ? attachment.mimeType.trim()
          : undefined;
      const renderAs = normalizeRenderAs(attachment.renderAs);
      const previewUrl =
        typeof attachment.previewUrl === 'string' && attachment.previewUrl.trim().length > 0
          ? attachment.previewUrl.trim()
          : undefined;
      const rawPreviewPath =
        typeof attachment.previewPath === 'string' && attachment.previewPath.trim().length > 0
          ? attachment.previewPath.trim()
          : '';

      if (rawUrl) {
        uiAttachments.push({
          name,
          mimeType,
          url: rawUrl,
          ...(renderAs ? { renderAs } : {}),
          ...(previewUrl ? { previewUrl } : {}),
        });
        emailAttachments.push({
          name,
          mimeType,
          url: rawUrl,
          ...(renderAs ? { renderAs } : {}),
          ...(previewUrl ? { previewUrl } : {}),
        });
        continue;
      }

      if (!sessionId || !agentId) {
        return {
          uiAttachments: [],
          emailAttachments: [],
          error: 'File attachments require an active agent session.',
        };
      }

      const expandedPath = rawPath.startsWith('~')
        ? path.join(process.env.HOME || '', rawPath.slice(1))
        : rawPath;
      const absolutePath = path.resolve(expandedPath);
      if (!fs.existsSync(absolutePath)) {
        return {
          uiAttachments: [],
          emailAttachments: [],
          error: `Attachment file not found: ${rawPath}`,
        };
      }

      const stats = fs.statSync(absolutePath);
      if (!stats.isFile()) {
        return {
          uiAttachments: [],
          emailAttachments: [],
          error: `Attachment path is not a file: ${rawPath}`,
        };
      }

      const sessionPath = path.join(
        PathManager.getUserDataPath(),
        'agents',
        agentId,
        'sessions',
        sessionId
      );
      const artifactsDir = path.join(sessionPath, 'artifacts');
      fs.mkdirSync(artifactsDir, { recursive: true });
      const parsedSource = path.parse(absolutePath);
      const destinationName = `${parsedSource.name}-${Date.now().toString(36)}${parsedSource.ext}`;
      const destinationPath = path.join(artifactsDir, destinationName);
      fs.copyFileSync(absolutePath, destinationPath);

      const relativePath = `artifacts/${destinationName}`;
      const sessionAssetUri = buildSessionAssetUri(`sessions/${sessionId}/${relativePath}`);
      let previewRelativePath: string | undefined;
      let previewSessionAssetUri: string | undefined;
      let previewLocalPath: string | undefined;
      if (rawPreviewPath) {
        const expandedPreviewPath = rawPreviewPath.startsWith('~')
          ? path.join(process.env.HOME || '', rawPreviewPath.slice(1))
          : rawPreviewPath;
        const absolutePreviewPath = path.resolve(expandedPreviewPath);
        if (!fs.existsSync(absolutePreviewPath)) {
          return {
            uiAttachments: [],
            emailAttachments: [],
            error: `Attachment preview file not found: ${rawPreviewPath}`,
          };
        }
        const previewStats = fs.statSync(absolutePreviewPath);
        if (!previewStats.isFile()) {
          return {
            uiAttachments: [],
            emailAttachments: [],
            error: `Attachment preview path is not a file: ${rawPreviewPath}`,
          };
        }
        const parsedPreview = path.parse(absolutePreviewPath);
        const destinationPreviewName = `${parsedPreview.name}-${Date.now().toString(36)}-preview${parsedPreview.ext}`;
        previewLocalPath = path.join(artifactsDir, destinationPreviewName);
        fs.copyFileSync(absolutePreviewPath, previewLocalPath);
        previewRelativePath = `artifacts/${destinationPreviewName}`;
        previewSessionAssetUri = buildSessionAssetUri(
          `sessions/${sessionId}/${previewRelativePath}`
        );
      }
      uiAttachments.push({
        name,
        mimeType,
        size: stats.size,
        ...(renderAs ? { renderAs } : {}),
        ...(previewUrl ? { previewUrl } : {}),
        ...(previewRelativePath ? { previewRelativePath } : {}),
        ...(previewSessionAssetUri ? { previewSessionAssetUri } : {}),
        relativePath,
        sessionAssetUri,
      });
      emailAttachments.push({
        name,
        mimeType,
        size: stats.size,
        ...(renderAs ? { renderAs } : {}),
        ...(previewUrl ? { previewUrl } : {}),
        ...(previewLocalPath ? { previewLocalPath } : {}),
        localPath: destinationPath,
      });
    }

    return { uiAttachments, emailAttachments };
  }

  private buildSlackClarificationMessage(summary: string, details: string): string {
    if (details && details !== summary) {
      return `## Need clarification\\n${summary}\\n\\n${details}`;
    }
    return `## Need clarification\\n${summary}`;
  }

  private buildClarificationDisplayMessage(
    summary: string,
    details: string,
    questions: string[]
  ): string {
    const sections = [summary.trim()];
    const normalizedDetails = details.trim();
    if (normalizedDetails && normalizedDetails !== summary.trim()) {
      sections.push(normalizedDetails);
    }
    for (const question of questions) {
      const normalizedQuestion = question.trim();
      if (normalizedQuestion) {
        sections.push(normalizedQuestion);
      }
    }
    return sections.join('\n\n').trim();
  }

  private registerWaitingUserReply(
    action: 'request_clarification' | 'respond_to_user',
    args: Record<string, any>,
    context: ToolExecutionContext,
    displayMessage: string
  ): PendingApprovalEntry {
    const sessionId = context.sessionId?.trim();
    const agentId = context.agentId?.trim();
    if (!sessionId || !agentId) {
      throw new Error(`${action} requires agent and session context.`);
    }

    const { sessionPath } = this.ensureSessionPaths(agentId, sessionId);
    const interactionId = context.id?.trim() || randomUUID();
    const pendingEntry: PendingApprovalEntry = {
      id: interactionId,
      agentId,
      toolName: 'p1_system',
      presentation: {
        resolvedToolId: 'p1_system',
        displayName:
          action === 'request_clarification' ? 'Waiting for your answer' : 'Waiting for your reply',
        actionLabel: null,
        appIcon: null,
        appId: null,
      },
      arguments: { ...args, action },
      sessionId,
      sessionPath,
      requestedAt: new Date().toISOString(),
      status: 'pending',
      message: displayMessage,
      pausedType: 'manual',
      manualActions: [],
    };

    this.toolApprovalService.registerUserInputRequest(pendingEntry);
    return pendingEntry;
  }

  private consumePendingHandoffInput(sessionId?: string): CallToolResult | null {
    if (!sessionId) return null;
    const messages = container.resolve(PendingUserMessageService).consumeAll(sessionId);
    if (!messages.length) return null;
    const message = messages.join('\n\n');
    clearFinalizedFlag(sessionId);
    clearClarificationFlag(sessionId);
    return {
      content: [
        {
          type: 'text',
          text: `[INSTRUCTIONS] Follow-ups arrived before the handoff. Handle every queued message below in arrival order; distinguish agent feedback from human direction. Continue in this same session.\n\n${message}`,
        },
      ],
      isError: false,
      _meta: { x_aglit_user_msg: message, x_aglit_tool_skipped_for_user_message: true },
    };
  }

  private async waitForUserReply(
    pendingEntry: PendingApprovalEntry,
    context: ToolExecutionContext,
    resultMetadata: Record<string, unknown> = {}
  ): Promise<CallToolResult> {
    const sessionId = pendingEntry.sessionId!;
    const sessionPath = pendingEntry.sessionPath!;
    const action = pendingEntry.arguments.action as 'request_clarification' | 'respond_to_user';
    const consumeQueuedFollowUps = (): string => {
      try {
        const pendingService = container.resolve(PendingUserMessageService);
        return pendingService.consumeAll(sessionId).join('\n\n').trim();
      } catch (error) {
        console.warn('[SystemTools] Failed to consume queued follow-up for waiting reply:', error);
        return '';
      }
    };

    let userMessage = consumeQueuedFollowUps();
    let resolutionStatus: 'approved' | 'rejected' | 'aborted' | undefined;
    if (userMessage) {
      this.toolApprovalService.consumePendingApproval(pendingEntry.id, {
        status: 'approved',
        resolvedAt: new Date().toISOString(),
        message: userMessage,
        chosenActionId: 'reply',
      });
    } else {
      let resolution: Awaited<ReturnType<PausedToolService['waitForApprovalResolution']>>;
      try {
        resolution = await this.toolApprovalService.waitForApprovalResolution(pendingEntry.id, {
          abortSignal: context.abortSignal,
          pollerKind: 'execution_owner',
        });
      } catch (error) {
        this.toolApprovalService.consumePendingApproval(pendingEntry.id, {
          status: 'rejected',
          resolvedAt: new Date().toISOString(),
          message: 'The waiting provider invocation ended before a reply was delivered.',
        });
        throw error;
      }
      resolutionStatus = resolution.status;
      // The mailbox is authoritative and preserves separate identical messages. The
      // approval text is only a fallback for older transports that do not enqueue.
      userMessage = consumeQueuedFollowUps() || resolution.entry?.message?.trim() || '';
      if (resolution.status !== 'approved' || !userMessage) {
        // The follow-up may have been queued after this waiter was already consumed.
        userMessage = consumeQueuedFollowUps();
      }
    }
    userMessage = [userMessage, consumeQueuedFollowUps()].filter(Boolean).join('\n\n');
    if (!userMessage) {
      return this.createErrorResult(
        resolutionStatus === 'rejected'
          ? 'The user stopped this waiting interaction.'
          : 'The waiting interaction ended before a user reply was delivered.'
      );
    }

    await updateSessionPrewarmState(sessionPath, {
      awaitingUserMessage: false,
      hiddenUntilUserMessage: false,
      context: null,
    });
    await this.taskService
      .applyChatSessionTaskLifecycleEvent(sessionId, 'user_message', userMessage)
      .catch(error => {
        console.warn('[SystemTools] Failed to reactivate linked task after user reply:', error);
      });

    return {
      content: [
        {
          type: 'text',
          text: [
            '[INSTRUCTIONS] The user replied while this tool was waiting. Treat this as the next user turn and continue in the same session.',
            '',
            `[USER MESSAGE] ${userMessage}`,
          ].join('\n'),
        },
      ],
      isError: false,
      _meta: {
        ...resultMetadata,
        nextUserMessage: userMessage,
        x_aglit_user_msg: userMessage,
        waitingForUserResolved: true,
        action,
      },
    };
  }

  private async handleRequestClarification(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const queuedFollowUp = this.consumePendingHandoffInput(context?.sessionId);
    if (queuedFollowUp) return queuedFollowUp;
    const detectCutoff = args.detect_cutoff !== false;
    const sessionId =
      (typeof args.sessionId === 'string' && args.sessionId.trim()) ||
      (context?.sessionId ?? '').trim();
    const resolvedAgentId =
      typeof context?.agentId === 'string' && context.agentId.trim().length > 0
        ? context.agentId.trim()
        : 'root-agent';
    const allowedInputTypes = new Set([
      'unavailable_credential',
      'mfa',
      'captcha',
      'external_approval',
      'physical_action',
    ]);
    const inputType = typeof args.inputType === 'string' ? args.inputType.trim() : '';

    if (!allowedInputTypes.has(inputType)) {
      return {
        content: [
          {
            type: 'text',
            text: 'request_clarification requires inputType to identify a genuinely unavailable credential, MFA, CAPTCHA, external approval, or physical action. Repair and retry recoverable auth, browser, terminal, local-dev, proof, transport, and deployment failures automatically.',
          },
        ],
        isError: true,
      };
    }

    if (!sessionId) {
      return {
        content: [{ type: 'text', text: 'request_clarification requires an active sessionId' }],
        isError: true,
      };
    }

    const details =
      typeof args.details === 'string' && args.details.trim().length > 0 ? args.details.trim() : '';
    const summaryCandidate =
      typeof args.summary === 'string' && args.summary.trim().length > 0
        ? args.summary.trim()
        : details;
    const summary = summaryCandidate.length > 0 ? summaryCandidate : null;
    const questions = Array.isArray(args.questions)
      ? args.questions
          .filter((question): question is string => typeof question === 'string')
          .map(question => question.trim())
          .filter(question => question.length > 0)
      : [];

    if (!summary) {
      return {
        content: [{ type: 'text', text: 'request_clarification requires a summary description' }],
        isError: true,
      };
    }

    const pendingApprovals = this.toolApprovalService
      .listPendingApprovalsForSession(sessionId)
      .filter(entry => entry.pausedType !== 'manual');
    if (pendingApprovals.length > 0) {
      const pendingApproval = pendingApprovals[pendingApprovals.length - 1];
      return {
        content: [
          {
            type: 'text',
            text: `PENDING_APPROVAL: approval ${pendingApproval.id} is already awaiting a decision. Do not request clarification or run additional tools until it is resolved.`,
          },
        ],
        isError: false,
        _meta: {
          approvalRequired: true,
          approvalStatus: 'pending',
          pendingApprovalId: pendingApproval.id,
          pendingApprovalCount: pendingApprovals.length,
          clarificationSuppressed: true,
          result: {
            status: 'pending_approval',
            pendingApprovalId: pendingApproval.id,
            pendingApprovalCount: pendingApprovals.length,
          },
        },
      };
    }

    if (context?.agentId && context?.sessionId) {
      try {
        const todoSummary = await this.sessionTodoService.getSummary(
          context.agentId,
          context.sessionId
        );
        if (todoSummary.unresolvedItems.length === 0) {
          return {
            content: [
              {
                type: 'text',
                text: 'request_clarification is only allowed when there are unresolved todos. Use respond_to_user instead.',
              },
            ],
            isError: true,
          };
        }
      } catch (error) {
        console.warn('âš ï¸ [SystemTools] Failed to validate clarification against todos:', error);
      }
    }

    const cutoffSignal = detectCutoff
      ? this.detectRecentSpeechCutoff()
      : { suspected: false, entries: [] };

    if (!context?.agentId || !context.sessionId) {
      return this.createErrorResult('request_clarification requires agent and session context.');
    }
    const clarificationDisplayMessage = this.buildClarificationDisplayMessage(
      summary,
      details,
      questions
    );

    try {
      if (context?.sessionId) {
        const sessionPath = path.join(
          PathManager.getUserDataPath(),
          'agents',
          resolvedAgentId,
          'sessions',
          context.sessionId
        );
        await updateSessionPrewarmState(sessionPath, {
          awaitingUserMessage: true,
          // Clarification pauses should keep the conversation visible so users can
          // immediately see what input is needed.
          hiddenUntilUserMessage: false,
        });
      }
    } catch (error) {
      console.warn('âš ï¸ [SystemTools] Failed to mark session awaiting user message:', error);
    }

    setSessionHiddenUntilUserMessage(sessionId, false);
    // Register the durable interaction before publishing the prompt through any channel. A fast
    // user reply must always have an authoritative waiter to resolve.
    const waitingInteraction = this.registerWaitingUserReply(
      'request_clarification',
      args,
      context,
      clarificationDisplayMessage || summary
    );
    await this.postSlackRelayMessage(
      sessionId,
      this.buildSlackClarificationMessage(summary, details)
    ).catch(error => {
      console.warn('[SystemTools] Failed to relay clarification to Slack:', error);
    });
    await this.postEmailRelayMessage(
      sessionId,
      this.buildSlackClarificationMessage(summary, details),
      { agentId: resolvedAgentId, auditLinkLabel: 'Assist' }
    ).catch(error => {
      console.warn('[SystemTools] Failed to relay clarification to email:', error);
    });
    await this.maybeSpeakEmailRelayMessage(sessionId, summary, context).catch(error => {
      console.warn('[SystemTools] Failed to speak clarification acknowledgement:', error);
    });
    const clarificationAgent = await this.agentService.getAgent(resolvedAgentId).catch(() => null);
    void this.agentService.sendTaskClarificationRequiredPushNotification(
      resolvedAgentId,
      clarificationAgent?.name || resolvedAgentId,
      sessionId,
      summary,
      undefined
    );

    if (clarificationDisplayMessage && context?.agentId && context?.sessionId) {
      try {
        const { sessionPath } = this.ensureSessionPaths(context.agentId, context.sessionId);
        let alreadyLogged = false;
        if (hasSessionTimelineEntries(sessionPath)) {
          const recentEntries = readRecentSessionTimelineEntries(sessionPath, { limit: 5 });
          for (const entry of recentEntries) {
            if (
              entry?.role === 'assistant' &&
              typeof entry?.content === 'string' &&
              entry.content.trim() === clarificationDisplayMessage
            ) {
              alreadyLogged = true;
              break;
            }
          }
        }

        if (!alreadyLogged) {
          const timestamp = new Date().toISOString();
          appendSessionTimelineEntry(sessionPath, {
            role: 'assistant',
            content: clarificationDisplayMessage,
            timestamp,
            metadata: {
              messageType: 'message',
              fromRequestClarificationTool: true,
            },
          });
          emitEventToSession(sessionId, {
            type: 'message_added',
            message: {
              role: 'assistant',
              content: clarificationDisplayMessage,
              timestamp,
              metadata: {
                messageType: 'message',
                fromRequestClarificationTool: true,
              },
            },
          });
        }
      } catch (error) {
        console.warn('[SystemTools] Failed to persist clarification prompt:', error);
      }
    }

    // Keep the linked task active while the same provider invocation waits. The pending
    // interaction below is the single durable source of truth for the UI and reply path.
    const linkedTask = await this.taskService
      .applyChatSessionTaskLifecycleEvent(
        sessionId,
        'request_clarification',
        clarificationDisplayMessage || summary
      )
      .catch(error => {
        console.warn('[SystemTools] Failed to pause linked task for clarification:', error);
      });

    return this.waitForUserReply(waitingInteraction, context as ToolExecutionContext, {
      cutoffSuspected: cutoffSignal.suspected,
      cutoffSnippets: cutoffSignal.entries,
      ...(linkedTask ? { taskId: linkedTask.id } : {}),
    });
  }

  private normalizeManualActions(actionsInput: any): ManualActionChoice[] {
    const DEFAULT_ACTIONS: ManualActionChoice[] = [
      { id: 'done', label: 'Done' },
      { id: 'find_alternative', label: 'Find alternative' },
    ];

    if (!Array.isArray(actionsInput)) {
      return DEFAULT_ACTIONS;
    }

    const normalized: ManualActionChoice[] = [];
    for (const raw of actionsInput.slice(0, 2)) {
      if (!raw || typeof raw !== 'object') continue;
      const labelRaw =
        typeof (raw as any).label === 'string' ? (raw as any).label.trim() : undefined;
      if (!labelRaw) continue;
      const wordLimit = labelRaw.split(/\s+/).slice(0, 3).join(' ');
      const id =
        typeof (raw as any).id === 'string' && (raw as any).id.trim()
          ? (raw as any).id.trim()
          : randomUUID();
      normalized.push({
        id,
        label: wordLimit,
        payload:
          (raw as any).payload && typeof (raw as any).payload === 'object'
            ? ((raw as any).payload as Record<string, any>)
            : undefined,
      });
    }

    return normalized.length > 0 ? normalized : DEFAULT_ACTIONS;
  }

  // System tools don't need setup - no setup methods implemented
}
