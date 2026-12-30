import { readAgentChatPolicy } from '../../../task/agent-chat-policy';
import { resolveModelProxyPreference } from '@aglit-ai/runtime-api/provider/account-model';
import { requestProjectControl } from '../../../provider/project-page-control';
import { readProjectSurface } from '../../../provider/project-surface';
import { projectPreferences } from '../../../provider/project-preferences';
import { projectPreferencePrincipal } from '../../../provider/project-preference-resolution';
import { employeeStoragePath } from '@aglit-ai/runtime-api/node/identity/installed-employee-identity';
import {accountServerController} from '../../../user/account-server-service';
import { agentSettings } from '../../../provider/agent-settings';
import { currentModelOwner } from '../../../provider/user-model-connections';
import { manageModelProxy } from './tools/model-proxy-tool';
import { requestCustomerHostVmControl, requestCustomerVmDiskResize } from '../../../user/customer-host-vm-control';
import { MAX_DURABLE_JSON_BYTES } from '@aglit-ai/runtime-api/node/approvals/native-mcp-durable-json-limits';
﻿/**
 * System Tools Provider
 * Provides core system functionality for agent operations
 */

import { randomUUID } from 'crypto';
import { isDeepStrictEqual } from 'node:util';
import * as fs from 'fs';
import * as path from 'path';
import { advanceApprovalCoverage, fenceToolUseWrite, inspectApprovalProjection, withApprovalCoverageFence } from '@aglit-ai/runtime-api/node/approvals/native-mcp-approval-projection';

import {
  AppMemoryUpdate,
  CallToolResult,
  ComputerMetricsToolResult,
  EntityMemory,
  ExtendedJSONSchema,
  GlobalMemoryOperation,
  type LiveStream,
  type LiveStreamSubtitleTrack,
  P1ChatInput,
  P1TodoInput,
  RespondToUserAttachmentInput,
  SessionBugReport,
  SessionMessageAttachment,
  type VisualFrame,
  WebsiteMemoryUpdate,
  WELL_KNOWN_APP_IDS,
  getToolSchema,
  getToolActionInputSchema,
} from '@aglit-ai/types';
import { container, inject, singleton } from 'tsyringe';

import {
  buildSessionAssetUri,
  isAnySessionAssetUri,
  stripAnySessionAssetScheme,
} from '@aglit-ai/runtime-api/node/conversations/app-scheme';
import {
  AGLIT_DEEP_LINK_SCHEME,
  buildSystemDeepLink,
  isSystemDeepLinkPatternId,
  listSystemDeepLinkPatterns,
  type SystemDeepLinkBuildResult,
} from '../../../../utils/system-deep-link-registry';
import { PathManager } from '../../../../utils/path-manager';
import { copyAudioPlaybackAsset } from './audio-playback-asset';
import { buildDeferredActionAudit, buildDeferredActionResult } from '../../deferred-tool-result-contract';
import { resolveProofMedia, resolveSessionImageAsset } from '../../proof-media-service';
import { formatReplyMarkupError, validateReplyMarkup } from '../../reply-markup-validation';
import { EmployeeManagementService } from '../../../agent/employee-management-service';
import {
  applyAgentGlobalMemoryUpdates,
  readAgentMemories,
  writeAgentMemories,
} from '../../../agent/agent-memory-storage';
import { buildSystemPromptWithAssets } from '../../../agent/agent-system-prompt-service';
import { PausedToolService, PendingApprovalEntry } from '../../../../runtime/desktop-approvals';
import { isSavedCredentialApproval, SAVED_CREDENTIAL_APPROVAL_REFUSAL } from '../../../agent/saved-credential-approval';
import {
  ChatHistoryService,
  readSessionConfig,
  updateSessionAgentMode,
  updateSessionActivityState,
  updateSessionPrewarmState,
  updateSessionTitle,
} from '../../../chat/chat-history-service';
import { patchSessionConfigFile, writeSessionConfigFile } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { saveChatCoverImage } from './chat-cover-image';
import { replaceFollowUpSuggestions } from './follow-up-suggestions';
import {
  appendSessionTimelineEntry,
  ensureSessionTimeline,
  readRecentSessionTimelineEntries,
} from '@aglit-ai/runtime-api/node/conversations/session-timeline-log';
import {
  ChatOrchestratorService,
  deferNativePendingTodoReply,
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
import { reconcileNativeMcpGeneration } from '../../../provider/codex-pending-mcp-ownership';
import { nativeMcpLegacyCancel } from '../../../provider/native-mcp-legacy-cancel';
import { coldStopResidentProviderProcessesForSession } from '../../../chat/provider-process-tree-service';
import { isInternalQueuedMessageSource } from '../../../chat/hidden-user-message-projection';
import { persistSessionTerminalState } from '../../../../runtime/desktop-conversation-lifecycle';
import { ConversationSearchService } from '../../../chat/conversation-search-service';
import { SessionTodoService } from '../../../chat/session-todo-service';
import { DesktopService } from '../../../core/desktop-automation-service';
import { FileStorageManager } from '../../../core/file-storage-manager';
import { resolveSessionPath, getAgentSessionPath } from '@aglit-ai/runtime-api/node/conversations/session-path-resolver';
import { WindowRecordingService } from '../../../core/window/window-recording-service';
import { LiveStreamControllerService } from '../../../live-stream/live-stream-controller-service';
import { StreamStateRepository } from '../../../../runtime/desktop-streams';
import type { DesktopAppProfileService } from '../../../profile/desktop-app-profile-service';
import { AudioRecordingService } from '../../../core/audio-recording-service';
import { ComputerMetricsService } from '../../../core/computer-metrics-service';
import * as appMemoryService from '../../../memory/app-memory-service';
import * as websiteMemoryService from '../../../memory/website-memory-service';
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
  ProviderTool,
  ToolExecutionContext,
  deriveProviderMetadata,
} from '../../tool-provider-types';
import type { ToolsProviderService } from '../../tools-provider-service';
import { filterInputSchemaByAllowedActions } from '../../../../utils/tool-action-allowlist';
import { filterSchemaActionsForOs } from '../../../../utils/tool-schema-os-filter';
import { addFrameworkParamsToSchema, enforceReasonRequirementOnSchema } from '../../../../utils/tool-reason-schema';
import { BaseTool } from '../base-tool';
// Consolidated tools
// NOTE: AgentTool, McpTool, and ToolTool are registered by AgentBuilderProvider (not here)
import { CameraTool } from './tools/camera-tool';
import { ChatHistoryTool } from './tools/chat-history-tool';
import { ChatTool } from './tools/chat-tool';
import { DesktopSessionTool } from './tools/desktop-session-tool';
import { PublicChatTool } from './tools/public-chat-tool';
import { ApprovalsTool } from './tools/approvals-tool';
import { AnywhereAccessTool } from './tools/anywhere-access-tool';
import { TranscribeAudioTool } from './tools/transcribe-audio-tool';
import { PasswordsTool } from './tools/passwords-tool';
import { TaskTool } from './tools/task-tool';
import { EmployeeTool } from './tools/employee-tool';
import { PipelineTool } from './tools/pipeline-tool';
import { RepoTool } from './tools/repo-tool';
import { openWindowedChats } from './tools/open-windowed-chats';
import { TodoTool } from './tools/todo-tool';
import { requireBiometricToolApproval } from './tools/biometric-approval';
import { UpdateSystemTool } from './tools/update-system-tool';
import { recordChatIncident } from '../../../chat/chat-incidents';
import { ViewLiveStreamsTool } from './tools/view-live-streams-tool';
import { WaitTool } from './tools/wait-tool';
// Debug tools
import { CameraCaptureService } from '../../../core/camera/camera-capture-service';
import { RemoteCameraService } from '../../../core/camera/remote-camera-service';
import { ExecuteAppJsTool } from './tools/execute-app-js-tool';
import { ViewAppLogsTool } from './tools/view-app-logs-tool';
// Voice TTS for approval confirmations
import { voiceTTSService } from '../../../voice/voice-tts-service';
const RESPOND_TO_USER_RELAY_TIMEOUT_MS = 5_000;




type MemorySearchSource = 'global' | 'app' | 'website' | 'session';

interface MemorySearchResultEntry {
  source: MemorySearchSource;
  content: string;
  score: number;
  entityId?: string;
  memoryId?: string;
  updatedAt?: string;
  sessionId?: string;
  title?: string;
  snippet?: string;
}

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
  // Wait for runtime updates; Codex owns user-facing messages and speech.
  private waitTool: WaitTool;
  private updateSystemTool: UpdateSystemTool;
  private viewLiveStreamsTool: ViewLiveStreamsTool;
  private cameraTool: CameraTool;
  private transcribeAudioTool: TranscribeAudioTool;
  private passwordsTool: PasswordsTool;
  private anywhereAccessTool: AnywhereAccessTool;

  // Consolidated tools
  // NOTE: AgentTool, McpTool, and ToolTool are registered by AgentBuilderProvider
  private chatTool: ChatTool;
  private chatHistoryTool: ChatHistoryTool;
  private todoTool: TodoTool;
  private approvalsTool: ApprovalsTool;
  private taskTool: TaskTool;
  private employeeTool: EmployeeTool;
  private pipelineTool: PipelineTool;
  private repoTool: RepoTool;
  private publicChatTool: PublicChatTool;
  private desktopSessionTool: DesktopSessionTool;

  // Debug tools (for self-testing and debugging)
  private executeAppJsTool: ExecuteAppJsTool;
  private viewAppLogsTool: ViewAppLogsTool;

  // ToolsProviderService for list_tools
  private toolsProviderService?: ToolsProviderService;
  private speechClipMusicAnalysisCache = new Map<string, SpeechClipMusicAnalysis>();
  private speechClipMusicAnalysisCacheLoaded = false;

  constructor(
    @inject('EmployeeManagementService') private agentService: EmployeeManagementService,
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
  ) {
    // System runtime tools
    this.waitTool = new WaitTool();
    this.viewLiveStreamsTool = new ViewLiveStreamsTool(this.streamStateRepository);
    this.updateSystemTool = new UpdateSystemTool();
    this.cameraTool = new CameraTool(this.cameraCaptureService, this.remoteCameraService);
    this.transcribeAudioTool = new TranscribeAudioTool();
    this.passwordsTool = new PasswordsTool();
    this.anywhereAccessTool = new AnywhereAccessTool();
    // Consolidated tools
    // ChatHistoryTool must be created first since ChatTool delegates to it
    this.chatHistoryTool = new ChatHistoryTool(
      this.chatHistoryService,
      this.conversationSearchService
    );
    this.chatTool = new ChatTool(
      this.agentService,
      this.sessionOrchestrator,
      this.chatHistoryTool
    );
    this.todoTool = new TodoTool(
      this.sessionTodoService,
      this.chatHistoryService, // Completed todos remain subject to the existing manager review.
      async ({ employeeId, sessionId, todoId, todoContent, cancelledReason, cancelledType }) => {
        const agent = await this.agentService.getAgent(employeeId).catch(() => null);
        await this.agentService.sendTodoCancelledPushNotification(
          employeeId,
          agent?.name || employeeId,
          sessionId,
          todoId,
          todoContent,
          cancelledReason,
          cancelledType
        );
      },
      async ({
        employeeId,
        sessionId,
        todoId,
        todoContent,
        completionSummary,
        imageUrl,
        toolExecutionId,
        toolName,
      }) => {
        const agent = await this.agentService.getAgent(employeeId).catch(() => null);
        await this.agentService.sendTodoCompletedPushNotification(
          employeeId,
          agent?.name || employeeId,
          sessionId,
          todoId,
          todoContent,
          completionSummary,
          imageUrl,
          { toolExecutionId, toolName }
        );
      }
    );
    this.approvalsTool = new ApprovalsTool(
      this.agentService,
      this.toolApprovalService,
      this.systemSettingsService
    );
    this.taskTool = new TaskTool(this.taskService, this.taskWebhookService, this.agentService);
    this.employeeTool = new EmployeeTool();
    this.pipelineTool = new PipelineTool();
    this.repoTool = new RepoTool();
    this.publicChatTool = new PublicChatTool(this.remoteAccessService);
    // NOTE: AgentTool is registered by AgentBuilderProvider
    this.desktopSessionTool = new DesktopSessionTool(
      this.desktopService,
      this.windowRecordingService
    );

    // Debug tools (for self-testing and debugging the app)
    this.executeAppJsTool = new ExecuteAppJsTool();
    this.viewAppLogsTool = new ViewAppLogsTool();
  }

  /**
   * Update the ToolsProviderService reference for list_tools
   * Called by FirstPartyToolsProviderService after initialization
   */
  public setToolsProviderService(service: ToolsProviderService): void {
    this.toolsProviderService = service;
  }

  getTools(): ProviderTool[] {
    // System runtime tools (only those with schemas)
    const systemRuntimeTools = [
      this.cameraTool,
      this.passwordsTool,
      this.viewLiveStreamsTool,
    ].map(tool => this.toProviderTool(tool));

    // Consolidated tools (Builder category)
    // NOTE: AgentTool, McpTool, and ToolTool are registered by AgentBuilderProvider
    const consolidatedBuilderTools = [
      { ...this.toProviderTool(this.chatTool), categories: ['Builder'] },
      { ...this.toProviderTool(this.todoTool), categories: ['System'] },
      { ...this.toProviderTool(this.approvalsTool), categories: ['System'] },
      { ...this.toProviderTool(this.taskTool), categories: ['Builder'] },
      { ...this.toProviderTool(this.employeeTool), categories: ['Builder'] },
      { ...this.toProviderTool(this.pipelineTool), categories: ['Builder'] },
      { ...this.toProviderTool(this.repoTool), categories: ['Builder'] },
      // NOTE: publicChatTool is NOT registered separately - its publish/unpublish actions
      // are handled by chatTool which delegates to publicChatTool internally
    ];

    // Entity memory tools (consolidated action-based tool)
    // p1_memory is the unified tool with type: 'app' | 'website'
    const memoryTools: ProviderTool[] = [this.schemaTool('p1_memory')];

    // Core consolidated tool (wait, approve, reject, stop_session, update)
    const coreTool = this.schemaTool('p1_system');

    // Remote tool (only for remote MCP access - web/mobile clients)
    const remoteTool = this.schemaTool('p1_remote');

    const tools: ProviderTool[] = [
      // System runtime tools first
      ...systemRuntimeTools,
      // Core consolidated tool (wait, approve, reject, stop_session, update)
      coreTool,
      this.schemaTool('p1_vm'),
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

      case 'p1_vm': {
        try {
          const result=await requestCustomerVmDiskResize({storage:container.resolve<FileStorageManager>('StorageManager'),chats:this.chatHistoryService,tasks:this.taskService},args,context);
          return {content:[{type:'text',text:JSON.stringify(result)}],_meta:{result}};
        }catch{return this.createErrorResult('Original mini computer resize is unavailable or has an unresolved request. Inspect status before retrying.',{action:args?.action});}
      }
      case 'p1_livestream': {
        const action = typeof args?.action === 'string' ? args.action : 'view';
        switch (action) {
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
      // Routes based on action: wait, approve, reject, stop_session, update
      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      case 'p1_system': {
        const action = args.action as string | undefined;
        switch (action) {
          case 'record_incident': {
            try {
              const incident_id = await recordChatIncident(container.resolve<FileStorageManager>('StorageManager'), args, context);
              const result = { action, success: true, incident_id };
              return { content: [{ type: 'text', text: JSON.stringify(result) }], _meta: { result } };
            } catch (error) {
              return this.createErrorResult(error instanceof Error ? error.message : 'Could not record incident', { action });
            }
          }
          case 'host_vm_control': {
            try {
              const result = await requestCustomerHostVmControl({
                storage: container.resolve<FileStorageManager>('StorageManager'), chats: this.chatHistoryService, tasks: this.taskService,
              }, args, context);
              return { content: [{ type: 'text', text: JSON.stringify(result) }], _meta: { result } };
            } catch {
              return this.createErrorResult('Original host VM action is unavailable, held, unsupported, or has an unresolved request. Inspect status before taking further action.', { action: 'host_vm_control' });
            }
          }
          case 'get_account_server':
          case 'inspect_account_server':
          case 'set_account_server':
          case 'sign_in_account_server': {
            try {
              const result=await accountServerController(container.resolve<FileStorageManager>('StorageManager')).run({ action: args.action, ...(args.server_url !== undefined ? {server_url: args.server_url} : {}), ...(args.provider_id !== undefined ? {provider_id: args.provider_id} : {}) });
              return {content:[{type:'text',text:JSON.stringify(result)}],_meta:{result}};
            }catch(error){return this.createErrorResult(error instanceof Error?error.message:'Account server unavailable',{action:args.action});}
          }
          case 'project_page': {
            try {
              if (!context?.employeeId || !context.sessionId) throw Error('A live chat is required');
              const { employeeId, sessionId } = context;
              const storage = container.resolve<FileStorageManager>('StorageManager');
              const config = readSessionConfig(resolveSessionPath(storage, { employeeId, sessionId, ensureDirectory: false }));
              const directory = config && (config.workingDirectorySource === 'user' || config.syncedProject || config.reassignedProject)
                ? config.workingDirectory || config.project : undefined;
              const local = typeof directory === 'string' && (await readProjectSurface(directory))?.local;
              if (!local || local.employeeId !== employeeId) throw Error('Open this chat on the source computer of a localhost project.');
              const answer = await requestProjectControl(employeeId, sessionId, local.id, args);
              const result = { action, answer };
              return { content: [{ type: 'text', text: JSON.stringify(result) }], _meta: { result } };
            } catch (error) {
              return this.createErrorResult(error instanceof Error ? error.message : 'Project unavailable', { action });
            }
          }
          case 'review_dev_swarm':
          case 'read_project_wiki':
          case 'read_project_dashboards':
          case 'refresh_project_dashboard':
          case 'record_dev_swarm_publication':
          case 'prepare_dev_swarm_feedback':
          case 'inspect_dev_swarm_checkout':
          case 'sync_dev_swarm_checkout':
          case 'merge_dev_swarm_range':
          case 'check_dev_swarm_range':
          case 'rebuild_dev_runtime':
          case 'stress_test_dev_swarm':
          case 'inspect_dev_swarm_setup':
          case 'set_dev_swarm_branches':
          case 'set_dev_swarm_automation':
          case 'list_credential_files':
          case 'list_project_chats':
          case 'list_project_incidents':
          case 'start_merge_coordinator':
          case 'rebind_project':
          case 'get_team_projects':
          case 'initialize_project':
          case 'rename_project':
          case 'remove_project': {
            try {
              const result = await projectPreferences(container.resolve<FileStorageManager>('StorageManager'),args,context);
              return {content:[{type:'text',text:JSON.stringify(result)}],_meta:{result}};
            } catch (error) { return this.createErrorResult(error instanceof Error ? error.message : 'Project preferences unavailable',{action:args.action}); }
          }
          case 'get_agent_settings':
          case 'update_agent_hints':
          case 'update_agent_settings': {
            try {
              const storage = container.resolve<FileStorageManager>('StorageManager');
              const owner = await currentModelOwner(storage);
              let sharedMemoryOwner=false;
              try {sharedMemoryOwner=projectPreferencePrincipal(owner,context).ownerId===owner.ownerId;} catch { /* Existing local-summary access remains unchanged. */ }
              const result = await agentSettings(storage,args.action === 'update_agent_hints' ? {...args,action:'update_agent_settings',section:'hints'} : args,async()=>{
                const current = await currentModelOwner(storage);
                if(current.ownerId!==owner.ownerId || current.sessionId!==owner.sessionId) throw Error('Agent settings owner changed');
              },sharedMemoryOwner);
              const output = {...result,action:args.action};
              return {content:[{type:'text',text:JSON.stringify(output)}],_meta:{result:output}};
            } catch(error) {
              return this.createErrorResult(error instanceof Error ? error.message : 'Agent settings unavailable',{action:args.action});
            }
          }
          case 'model_proxy_read':
          case 'model_proxy': {
            try {
              const result = await manageModelProxy(args, context);
              return { content: [{ type: 'text', text: JSON.stringify(result) }], _meta: { result } };
            } catch (error) {
              return this.createErrorResult(error instanceof Error ? error.message : 'Model operation unavailable', { action: 'model_proxy' });
            }
          }
          case 'open_windowed_chats':
            return openWindowedChats(args, context, this.taskTool);
          case 'enable_anywhere_access':
          case 'disable_anywhere_access':
          case 'enable_anywhere_access_two_factor':
          case 'disable_anywhere_access_two_factor':
          case 'get_ssh_access':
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
          case 'native_mcp_approval_coverage': {
            const allowed = new Set(['action','mode','expected_epoch','x_aglit_ai_tool_reason',
              'x_aglit_ai_risk_score','x_aglit_ai_approval_request','x_aglit_ai_tool_approval_image']);
            if (Object.keys(args).some(key=>!allowed.has(key)) ||
                !['inspect','advance'].includes(args.mode) ||
                (args.expected_epoch !== undefined && (typeof args.expected_epoch !== 'string' ||
                  !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(args.expected_epoch))))
              return this.createErrorResult('Invalid approval coverage input');
            const sessionId = context?.sessionId, employeeId = context?.employeeId;
            if (!sessionId || !employeeId) return this.createErrorResult('Authenticated original session required');
            const storage = container.resolve(FileStorageManager);
            const sessionPath = resolveSessionPath(storage,{employeeId,sessionId,ensureDirectory:false});
            const writablePath = getAgentSessionPath(storage,employeeId,sessionId,{ensureParent:false});
            if (path.resolve(sessionPath)!==path.resolve(writablePath))
              return this.createErrorResult('Read-only session fallback cannot establish coverage');
            try {
              const result = args.mode === 'advance'
                ? await advanceApprovalCoverage(sessionPath,employeeId,args.expected_epoch)
                : { action:'native_mcp_approval_coverage', ...inspectApprovalProjection(sessionPath,employeeId) };
              return { content:[{type:'text',text:JSON.stringify(result)}], _meta:{result} };
            } catch (error) { return this.createErrorResult(error instanceof Error?error.message:String(error)); }
          }
          case 'native_mcp_legacy_cancel': {
            const allowed = new Set(['action','mode','selected_ids','expected_snapshot_sha256','reason',
              'x_aglit_ai_tool_reason','x_aglit_ai_risk_score','x_aglit_ai_approval_request','x_aglit_ai_tool_approval_image']);
            if (Object.keys(args).some(key => !allowed.has(key)) ||
                (args.mode !== 'preview' && args.mode !== 'request_cancel') ||
                !Array.isArray(args.selected_ids) || !args.selected_ids.length || args.selected_ids.length > 32 ||
                new Set(args.selected_ids).size !== args.selected_ids.length ||
                args.selected_ids.some((id: unknown) => typeof id !== 'string' ||
                  !/^exec-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)) ||
                (args.expected_snapshot_sha256 !== undefined &&
                  (typeof args.expected_snapshot_sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(args.expected_snapshot_sha256))) ||
                (args.reason !== undefined && (typeof args.reason !== 'string' || !args.reason.trim() || args.reason.length > 1000)) ||
                (args.mode === 'request_cancel' && (!args.expected_snapshot_sha256 || !args.reason ||
                  !Number.isInteger(args.x_aglit_ai_risk_score) || args.x_aglit_ai_risk_score < 70))) {
              return this.createErrorResult('Invalid audited legacy cancellation input');
            }
            const sessionId = context?.sessionId, employeeId = context?.employeeId;
            if (!sessionId || !employeeId) return this.createErrorResult('Authenticated original session required');
            const storage = container.resolve(FileStorageManager);
            const sessionPath = resolveSessionPath(storage, { employeeId, sessionId, ensureDirectory: false });
            const writablePath = getAgentSessionPath(storage, employeeId, sessionId, { ensureParent: false });
            if (path.resolve(sessionPath) !== path.resolve(writablePath))
              return this.createErrorResult('Read-only session fallback cannot be cancelled');
            try {
              const result = nativeMcpLegacyCancel({
                statePath: path.join(sessionPath,'.codex-home','.codex','pending-native-mcp.json'),
                sessionPath, sessionId, employeeId, store: storage.getToolApprovalRecoveryStore(),
                input: { mode: args.mode, selectedIds: args.selected_ids,
                  expectedSnapshotSha256: args.expected_snapshot_sha256, reason: args.reason },
                inspectVolatileState: () => this.toolApprovalService.inspectApprovalsForNativeMcpRecovery(sessionId, employeeId, sessionPath),
              });
              return { content: [{ type: 'text', text: JSON.stringify(result) }], _meta: { result } };
            } catch (error) {
              return this.createErrorResult(error instanceof Error ? error.message : String(error));
            }
          }
          case 'native_mcp_reconcile': {
            const allowed = new Set(['action', 'generation_id', 'mode', 'x_aglit_ai_tool_reason',
              'x_aglit_ai_risk_score', 'x_aglit_ai_approval_request', 'x_aglit_ai_tool_approval_image']);
            if (Object.keys(args).some(key => !allowed.has(key)) ||
                typeof args.generation_id !== 'string' ||
                !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(args.generation_id) ||
                (args.mode !== 'inspect' && args.mode !== 'reconcile')) {
              return this.createErrorResult('Invalid native MCP reconciliation input');
            }
            const sessionId = context?.sessionId;
            const employeeId = context?.employeeId;
            if (!sessionId || !employeeId) return this.createErrorResult('Authenticated original session required');
            const storage = container.resolve(FileStorageManager);
            const sessionPath = resolveSessionPath(storage, {
              employeeId, sessionId, ensureDirectory: false,
            });
            const writablePath = getAgentSessionPath(storage, employeeId, sessionId, { ensureParent: false });
            if (path.resolve(sessionPath) !== path.resolve(writablePath)) {
              return this.createErrorResult('Read-only session fallback cannot be reconciled');
            }
            const statePath = path.join(sessionPath, '.codex-home', '.codex', 'pending-native-mcp.json');
            try {
              const result = withApprovalCoverageFence(sessionPath, () =>
                reconcileNativeMcpGeneration(statePath, args.generation_id, sessionId,
                  args.mode, () => this.toolApprovalService.inspectApprovalsForNativeMcpRecovery(sessionId, employeeId, sessionPath)));
              return {
                content: [{ type: 'text', text: 'Native MCP generation ' + result.status }],
                _meta: { result: { action: 'native_mcp_reconcile', generation_id: args.generation_id, ...result } },
              };
            } catch (error) {
              return this.createErrorResult(error instanceof Error ? error.message : String(error));
            }
          }
          case 'set_follow_up_suggestions': {
            if (!context?.sessionId || !context.employeeId) {
              return this.createErrorResult('Authenticated original session required');
            }
            const { sessionPath } = this.ensureSessionPaths(
              context.employeeId, context.sessionId, this.resolveExplicitSessionPathFromContext(context)
            );
            const output = await replaceFollowUpSuggestions(sessionPath, args.suggestions);
            this.chatHistoryService.clearCache();
            emitEventToSession(context.sessionId, {
              type: 'follow_up_suggestions_updated',
              suggestions: output.suggestions,
              updatedAt: output.updatedAt,
              timestamp: output.updatedAt,
            });
            return { content: [{ type: 'text', text: JSON.stringify(output) }],
              structuredContent: output, _meta: { result: output }, isError: false };
          }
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
          case 'narrate':
            return this.handleNarrate(args, context);
          case 'speak':
            return this.handleSpeak(args, context);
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
          case 'execute_app_js':
            return this.executeAppJsTool.execute(args, context);
          case 'view_app_logs':
            return this.viewAppLogsTool.execute(args, context);
          case 'get_chat_config': {
            const normalizedArgs = {
              action: 'get_config' as const,
              employee_id: args.employeeId ?? context?.employeeId,
            };
            return this.handleGetConfig(normalizedArgs, context);
          }
          case 'update_chat_config': {
            const normalizedArgs = {
              action: 'update_config' as const,
              employee_id: args.employeeId ?? context?.employeeId,
              preferences: args.preferences,
              allowed_email_patterns: args.allowedEmailPatterns,
              custom_theme_css: args.customThemeCss,
              initial_message: args.initialMessage,
              default_voice_mode: args.defaultVoiceMode,
            };
            return this.handleUpdateConfig(normalizedArgs, context);
          }
          case 'list_resources': {
            if (!context?.employeeId) throw new Error('Authenticated employee is required');
            const { chatResourceRegistry } = await import('../../../core/chat-resource-registry');
            const records = chatResourceRegistry.list().filter(record => record.employeeId === context.employeeId && (!args.session_id || record.sessionId === args.session_id));
            return {content: [{type: 'text', text: JSON.stringify({resources: records, count: records.length})}]};
          }
          case 'cleanup_resources': {
            if (!context?.employeeId) throw new Error('Authenticated employee is required');
            const { cleanupChatResources } = await import('../../../core/chat-resource-cleanup');
            const report = await cleanupChatResources({employeeId: context.employeeId, sessionId: args.session_id});
            return {content: [{type: 'text', text: JSON.stringify(report)}]};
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
      case 'p1_todo': {
        const result = await this.todoTool.execute(args as P1TodoInput, context);
        // Emit event to update UI for add/mark_done actions
        const action = (args as P1TodoInput).action;
        if (context?.sessionId && (action === 'add' || action === 'mark_done')) {
          void this.emitTodosUpdated(context.employeeId, context.sessionId);
        }
        if (context?.sessionId && action === 'add' && result.isError !== true) {
          await this.taskService
            .applyChatSessionTaskLifecycleEvent(
              context.sessionId,
              'todo_added',
              'The agent added unfinished work to this task.'
            )
            .catch(error => {
              console.warn('[SystemTools] Failed to reactivate task after adding todos:', error);
            });
        }
        if (
          context?.sessionId &&
          context.employeeId &&
          (action === 'mark_done' || action === 'reopen') &&
          result.isError !== true
        ) {
          // Reconcile only after proof and the completion card have persisted.
          // Updating the task does not stop its provider or replace its final reply.
          await this.taskService
            .reconcileChatSessionTaskTodos(context.sessionId, context.employeeId)
            .catch(error => {
              console.warn('[SystemTools] Failed to reconcile task after completing a todo:', error);
            });
        }
        return result;
      }

      case 'p1_approvals':
        return this.approvalsTool.execute(args as any, context);

      case 'p1_task':
        return this.taskTool.execute(args, context);

      case 'p1_employee':
        return this.employeeTool.execute(args, context);
      case 'p1_pipeline':
        return this.pipelineTool.execute(args, context);
      case 'p1_repo':
        return this.repoTool.execute(args, context);

      case 'p1_system_public_chat':
        // Cast to P1ChatInput since PublicChatTool only handles publish/unpublish actions
        return this.publicChatTool.execute(
          args as unknown as Extract<P1ChatInput, { action: 'publish' | 'unpublish' }>,
          context
        );

      // Handle publish/unpublish as part of p1_chat (new consolidated tool)
      // Note: p1_chat is handled above - these are additional cases for backward compat

      // NOTE: p1_system_agent is handled by AgentBuilderProvider


      case 'p1_passwords':
        return this.passwordsTool.execute(args, context);

      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      // ENTITY MEMORY TOOLS
      // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
      case 'p1_memory': {
        // Unified memory tool - routes based on type
        const action = args.action as string | undefined;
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
    if (!context?.employeeId) {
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

    const agent = await this.agentService.getAgent(context.employeeId).catch(() => null);
    const sessionId = `remote-${randomUUID()}`;

    try {
      await this.remoteMcpSessionService.ensureActiveSession({
        employeeId: context.employeeId,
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
      if (!context?.employeeId) {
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

      const agent = await this.agentService.getAgent(context.employeeId);

      if (!agent) {
        return {
          content: [
            {
              type: 'text',
              text: `Agent '${context.employeeId}' not found in default agents configuration`,
            },
          ],
          isError: true,
        };
      }

      let memoryText: string | null = null;
      try {
        if (agent.memoryEnabled !== false) {
          memoryText = await readAgentMemories(context.employeeId);
        }
      } catch (error) {
        console.warn(
          `âš ï¸ [SystemToolsProvider] Failed to load memories for agent ${context.employeeId}:`,
          error
        );
      }

      const systemPrompt =
        buildSystemPromptWithAssets(agent, {memories:memoryText}) ||
        `You are ${agent.name || context.employeeId}`;

      const memorySection = this.formatMemoriesForPrompt(memoryText);

      const sessionId =
        context?.sessionId || `session_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

      const contentLines = [
        `**Agent:** ${agent.name || context.employeeId}`,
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
          ? 'Use stored memories when relevant to the current request.'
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

    const actionName = requestedAction?.toLowerCase();
    if (
      resolvedTool.id === 'p1_system' &&
      (actionName === 'require_user_input' || actionName === 'request_user_input')
    ) {
      return this.createErrorResult(
        'Use the Codex harness tool request_user_input directly to show a question card. ' +
          'If the harness does not expose it, ask the question in chat and keep the task open.'
      );
    }

    const osFilteredInputSchema = filterSchemaActionsForOs(
      resolvedTool.inputSchema,
      process.platform
    );
    const callableInputSchema = enforceReasonRequirementOnSchema(
      addFrameworkParamsToSchema(osFilteredInputSchema)
    );
    // Use the same generated
    // action contract as validateGeneratedToolInput so advertised fields/required
    // inputs exactly match what the execution boundary accepts.
    const generatedActionSchema = requestedAction
      ? getToolActionInputSchema(resolvedTool.id, requestedAction)
      : undefined;
    const filteredInputSchema = this.compactFilteredActionSchema(
      generatedActionSchema
        ? enforceReasonRequirementOnSchema(
            addFrameworkParamsToSchema(filterSchemaActionsForOs(generatedActionSchema, process.platform))
          )
        : requestedAction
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
      // A single-action lookup is repeated many times per chat; the tool description and
      // full action list are already in the tool catalog, so only whole-tool lookups carry them.
      ...(requestedAction ? {} : { description: resolvedTool.description }),
      ...(availableActions.length > 0 && !requestedAction ? { availableActions } : {}),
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

    return `${header}:\n\n${JSON.stringify(preview)}`;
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
    return `${truncated}\n\n(Truncated â€” only the first 4000 characters are shown.)`;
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

  private async handleComputerMetrics(): Promise<CallToolResult> {
    try {
      const snapshot = await this.computerMetricsService.getFreshMetrics();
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
    const employeeId = args.employee_id || context?.employeeId;
    if (!employeeId) {
      return {
        content: [{ type: 'text', text: 'employee_id is required to get chat configuration.' }],
        isError: true,
      };
    }

    try {
      const config = await this.remoteAccessService.getChatConfig(employeeId);
      let scenarios: unknown[] = [];
      try {
        const agentConfig = await this.agentService.getAgent(employeeId);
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
        employeeId,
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
        employeeId,
        scenarios,
        preferences: {
          showBrowserStream: preferences.showBrowserStream !== false,
          showTerminalStream: preferences.showTerminalStream !== false,
          hideToolUse: preferences.hideToolUse === true,
        },
        requireApiKey: false,
        authMode: 'email',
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
        employeeId,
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
    const employeeId = args.employee_id || context?.employeeId;
    if (!employeeId) {
      return {
        content: [{ type: 'text', text: 'employee_id is required to update chat configuration.' }],
        isError: true,
      };
    }

    const updates: {
      preferences?: {
        showBrowserStream?: boolean;
        showTerminalStream?: boolean;
        hideToolUse?: boolean;
      };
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
            text: 'No updates provided. Supply preferences, allowed_email_patterns, custom_theme_css, initial_message, or default_voice_mode.',
          },
        ],
        isError: true,
      };
    }

    try {
      const config = await this.remoteAccessService.updateChatSettings(employeeId, updates);
      const preferences = config.preferences || {
        showBrowserStream: true,
        showTerminalStream: true,
        hideToolUse: false,
      };
      const normalized = {
        action: 'update_config' as const,
        success: true,
        employeeId,
        preferences: {
          showBrowserStream: preferences.showBrowserStream !== false,
          showTerminalStream: preferences.showTerminalStream !== false,
          hideToolUse: preferences.hideToolUse === true,
        },
        requireApiKey: false,
        authMode: 'email',
        allowedEmailPatterns: Array.isArray(config.allowedEmailPatterns)
          ? config.allowedEmailPatterns
          : [],
        updatedAt: config.updatedAt,
        ...(typeof config.defaultVoiceMode === 'boolean' && {
          defaultVoiceMode: config.defaultVoiceMode,
        }),
      };
      return {
        content: [{ type: 'text', text: `Updated chat configuration for agent ${employeeId}.` }],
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
  private async emitTodosUpdated(employeeId?: string, sessionId?: string): Promise<void> {
    if (!employeeId || !sessionId) return;

    try {
      const todos = await this.sessionTodoService.list(employeeId, sessionId);
      const summary = await this.sessionTodoService.getSummary(employeeId, sessionId);

      emitEventToSession(sessionId, {
        type: 'todos_updated',
        data: {
          todos,
          summary,
        },
      }, employeeId);
    } catch (error) {
      console.warn('âš ï¸ [SystemTools] Failed to emit todos_updated event:', error);
    }
  }

  /** Called only by the original native runtime after its durable final-item projection. */
  public async completeNativeCodexResponse(input: {
    employeeId: string; sessionId: string; threadId: string; turnId: string; itemId: string; text: string;
  }): Promise<{ delivered: boolean; reason?: string }> {
    const { employeeId, sessionId, threadId, turnId, itemId } = input;
    if (![employeeId, sessionId].every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]+$/.test(id)) ||
        ![threadId, turnId, itemId].every(id => typeof id === 'string' && id.trim())) {
      return { delivered: false, reason: 'invalid_native_identity' };
    }
    const roots = [
      employeeStoragePath(PathManager.getUserDataPath(), employeeId, 'sessions', sessionId),
      path.join(PathManager.getUserDataPath(), 'sessions', sessionId),
    ];
    let sessionPath: string | undefined;
    let finalItem: ReturnType<typeof readRecentSessionTimelineEntries>[number] | undefined;
    for (const candidate of roots) {
      finalItem = readRecentSessionTimelineEntries(candidate, {
        limit: 1, newestFirst: true,
        predicate: entry => entry.role === 'assistant' &&
          entry.metadata?.fromProviderFinalAnswer === true &&
          entry.metadata?.providerThreadId === threadId &&
          entry.metadata?.providerTurnId === turnId &&
          entry.metadata?.providerItemId === itemId,
      })[0];
      if (finalItem) { sessionPath = candidate; break; }
    }
    if (!sessionPath || typeof finalItem?.content !== 'string' || !finalItem.content.trim()) {
      return { delivered: false, reason: 'native_final_not_persisted' };
    }
    const targetAgent = await this.agentService.getAgent(employeeId).catch(() => null);
    if (!targetAgent) return { delivered: false, reason: 'unknown_agent' };
    const context: ToolExecutionContext & { sessionId: string } = {
      id: `codex:${threadId}:${turnId}:${itemId}`, employeeId, sessionId,
    };
    // Use the original persisted item, never a replacement supplied by a second delivery path.
    const text = finalItem.content.trim();
    const attachments = this.normalizeFinalResponseAttachments(finalItem.metadata?.attachments, context);
    if (attachments.error) return { delivered: false, reason: attachments.error };
    const metadataProof = finalItem.metadata?.proof as { assetUri?: string; mimeType?: string; thumbnailAssetUri?: string } | undefined;
    const inlineProof = /!\[[^\]]*\]\((\/session-assets\/[^\s)]+)\)/.exec(text)?.[1];
    const proofUri = metadataProof?.assetUri ?? inlineProof;
    const proofResult = proofUri ? await resolveProofMedia({
      employeeId, sessionId, agentSessionPath: sessionPath, assetUri: proofUri,
      mimeType: metadataProof?.mimeType, thumbnailAssetUri: metadataProof?.thumbnailAssetUri,
    }) : {};
    if (proofUri && !proofResult.proof) return { delivered: false, reason: 'invalid_native_proof' };
    const proof = proofResult.proof;
    let hidden = finalItem.hidden === true;
    try {
      hidden ||= JSON.parse(fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf8')).hiddenUntilUserMessage === true;
    } catch { /* Missing config does not grant notification recipients; existing relay/agent gates apply. */ }
    const eligibility = await this.sessionTodoService.checkCanFinalize(employeeId, sessionId);
    await this.completeResponseEffects({
      context, targetEmployeeId: employeeId, targetAgent, resolvedFinalMessage: text,
      replyEvent: { id: context.id, createdAt: finalItem.timestamp },
      completesTask: eligibility.canFinalize, deferTodoReply: !eligibility.canFinalize,
      normalizedAttachments: attachments,
      proofImageForRelays: proof ? { path: proof.thumbnailPath, url: proof.thumbnailAssetUri } : {},
      hideFinalMessageInConversation: hidden,
    });
    return { delivered: true };
  }

  /** Completion delivery only: the caller owns publishing the original assistant item. */
  private async completeResponseEffects(input: {
    context: ToolExecutionContext & { sessionId: string };
    targetEmployeeId: string;
    targetAgent: Awaited<ReturnType<EmployeeManagementService['getAgent']>> | null;
    resolvedFinalMessage: string;
    replyEvent: { id: string; createdAt: string };
    completesTask: boolean;
    deferTodoReply: boolean;
    proofImageForRelays: { path?: string; url?: string };
    normalizedAttachments: { emailAttachments: EmailRelayAttachment[] };
    hideFinalMessageInConversation: boolean;
  }): Promise<void> {
    const { context, targetEmployeeId, targetAgent, resolvedFinalMessage, replyEvent, completesTask,
      deferTodoReply, proofImageForRelays, normalizedAttachments,
      hideFinalMessageInConversation } = input;
    await this.runBoundedResponseRelay('Slack', context.sessionId, () =>
      this.postSlackRelayMessage(context.sessionId, resolvedFinalMessage.trim())
    );
    const emailAttachments = proofImageForRelays.path
      ? this.buildEmailRelayAttachmentsWithProof(
          normalizedAttachments.emailAttachments,
          proofImageForRelays.path
        )
      : normalizedAttachments.emailAttachments;
    await this.runBoundedResponseRelay('email', context.sessionId, () =>
      this.postEmailRelayMessage(context.sessionId, resolvedFinalMessage.trim(), {
        employeeId: targetEmployeeId,
        attachments: emailAttachments,
      })
    );
    if (context?.sessionId) {
      await this.taskService.syncChatSessionTaskMetadata(context.sessionId, {
        latestUpdate: resolvedFinalMessage.trim(),
      });
      if (completesTask) {
        await this.taskService.reconcileChatSessionTaskTodos(context.sessionId, targetEmployeeId);
      }
      if (!deferTodoReply) {
        await persistSessionTerminalState(context.sessionId, 'completed', {
          employeeId: targetEmployeeId,
        });
      }
    }

    if (context?.sessionId && targetEmployeeId !== 'unknown') {
      const { sessionPath } = this.ensureSessionPaths(targetEmployeeId, context.sessionId);
      await updateSessionAgentMode(sessionPath, { autoApproveTools: false });
      await updateSessionPrewarmState(sessionPath, {
        awaitingUserMessage: false,
        hiddenUntilUserMessage: false,
      });
      await updateSessionActivityState(sessionPath, {
        respondedAt: new Date().toISOString(),
      });
      setSessionAutoApproveTools(context.sessionId, false);
      console.log(
        `ðŸ›‘ [SystemTools] Autopilot disabled after native final response for session ${context.sessionId}`
      );
    }

    const isHiddenEmployeeId =
      targetEmployeeId === 'hidden' ||
      targetEmployeeId.startsWith('agent-learning-') ||
      targetEmployeeId.startsWith('agent-learning-session-') ||
      targetEmployeeId.startsWith('agent-learning-tool-fix-');
    const isHiddenSessionId =
      typeof context?.sessionId === 'string' &&
      context.sessionId.trim().toLowerCase() === 'hidden';
    const shouldSkipNotifications = Boolean(
      targetAgent?.hidden === true ||
      isHiddenEmployeeId ||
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

    // A persisted native final is a reply even when the task still has open todos.
    // Task reconciliation above alone decides whether the work is complete.
    if (
      context?.sessionId &&
      targetEmployeeId !== 'unknown' &&
      !shouldSkipNotifications
    ) {
      const agentName = targetAgent?.name || targetEmployeeId;
      // Look up the first user message for the notification title
      let initialUserMessage: string | undefined;
      try {
        // Read one bounded page; reconstruction pins the original user ask onto it.
        // The default (every message and tool execution) parsed a whole session per
        // reply, which on long sessions caused GB-scale heap bursts.
        const conversation = await this.chatHistoryService.getConversationById(
          context.sessionId,
          targetEmployeeId,
          { includeMessages: true, includeToolExecutions: false, includeFullToolData: false, messageLimit: 1 }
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
        if (!shouldSuppressFocusedAppNotifications && readAgentChatPolicy(linkedTask)?.notifications !== false) {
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
        await this.agentService.sendSessionCompletedPushNotification(
          targetEmployeeId,
          agentName,
          context.sessionId,
          resolvedFinalMessage.trim(),
          initialUserMessage || linkedTask?.name || resolvedFinalMessage.trim(),
          proofImageForRelays.url, // Use HTTP URL for iOS push notification
          'reply',
          replyEvent
        );
      }
    }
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
    const requesterEmployeeId = context?.employeeId || 'root-agent';
    const responseClips = page.map(clip => {
      const audioExists = fs.existsSync(clip.audioPath);
      let sessionAssetUri: string | undefined;

      if (copyToSession && requesterSessionId && audioExists) {
        try {
          const sessionPath = resolveSessionPath(container.resolve(FileStorageManager), {
            employeeId: requesterEmployeeId,
            sessionId: requesterSessionId,
            ensureDirectory: true,
          });
          const artifactsDir = path.join(sessionPath, 'artifacts');
          fs.mkdirSync(artifactsDir, { recursive: true });
          const filename = path.basename(clip.audioPath);
          fs.copyFileSync(clip.audioPath, path.join(artifactsDir, filename));
          sessionAssetUri = buildSessionAssetUri(
            `agents/${requesterEmployeeId}/sessions/${requesterSessionId}/artifacts/${filename}`
          );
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
    args: Record<string, any>, context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const toolExecutionId = String(args.toolExecutionId ?? args.tool_execution_id ?? '').trim();
    const sessionId = String(args.sessionId ?? args.session_id ?? context?.sessionId ?? '').trim();
    const employeeId = String(args.employeeId ?? args.employee_id ?? context?.employeeId ?? 'root-agent').trim();
    if (!toolExecutionId || !sessionId || !employeeId || [sessionId, employeeId].some(id => !/^[a-zA-Z0-9_-]+$/.test(id))) {
      return { isError: true, content: [{ type: 'text', text: 'Valid toolExecutionId, sessionId and employeeId are required.' }] };
    }
    const userDataPath = PathManager.getUserDataPath();
    const candidates = [employeeStoragePath(userDataPath, employeeId, 'sessions', sessionId), path.join(userDataPath, 'sessions', sessionId)];
    let entry: ReturnType<typeof readRecentSessionTimelineEntries>[number] | undefined;
    for (const sessionPath of candidates) {
      entry = readRecentSessionTimelineEntries(sessionPath, {
        limit: 1, newestFirst: true,
        predicate: value => value.role === 'tool' && value.tool_use_id === toolExecutionId,
      })[0];
      if (entry) break;
    }
    if (!entry) return { isError: true, content: [{ type: 'text', text: 'No tool result found in this chat.' }] };
    const metadata = entry.metadata ?? {};
    const pending = metadata.approvalStatus === 'pending' || entry.content === 'PENDING_APPROVAL' || entry.content === 'PENDING_EXECUTION' || metadata.isExecuting === true;
    const failed = entry.is_error === true;
    let storedResponse: unknown = entry.content;
    try { storedResponse = JSON.parse(entry.content); } catch { /* Plain text tool output. */ }
    const responseObject = storedResponse && typeof storedResponse === 'object' && !Array.isArray(storedResponse)
      ? storedResponse as Record<string, unknown> : { content: storedResponse };
    const payload = buildDeferredActionResult({
      status: pending ? 'pending' : failed ? 'failed' : 'completed', toolExecutionId,
      toolName: entry.tool_name ?? 'unknown', isExecuting: pending, isError: failed,
      ...(pending ? { nextStepHint: 'The original tool call is still pending. Do not start a duplicate action.' }
        : { response: this.sanitizeToolResultPayloadForModel(responseObject) ?? undefined }),
    });
    const viewedToolAction = entry.arguments?.action;
    return { content: [{ type: 'text', text: JSON.stringify(payload) }], isError: false,
      _meta: { result: {
        ...buildDeferredActionAudit(payload),
        ...(typeof viewedToolAction === 'string' ? { viewedToolAction } : {}),
      } } };
  }

  // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  // REMOTE MCP â€“ Support Methods
  //
  // These are ONLY invoked by the remote MCP HTTP server using:
  //   SystemToolsProvider.executeTool(name, args, null, { sessionId, employeeId })
  //
  // They:
  //   â€¢ Append to the session timeline (session history)
  //   â€¢ Best-effort emit events via emitEventToSession (if applicable)
  // â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

  private ensureSessionPaths(
    employeeId: string,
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
      employeeStoragePath(userDataPath, employeeId, 'sessions'),
    ].map(root => path.resolve(root));
    const isAllowedExplicitPath =
      normalizedExplicitPath !== null &&
      path.basename(normalizedExplicitPath) === sessionId &&
      allowedSessionRoots.some(root => {
        const relative = path.relative(root, normalizedExplicitPath);
        return relative === sessionId;
      });
    const agentSessionPath = employeeStoragePath(userDataPath, employeeId, 'sessions', sessionId);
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
    const employeeId = context?.employeeId;

    if (!sessionId || !employeeId) {
      return {
        content: [
          {
            type: 'text',
            text: 'Missing sessionId/employeeId in MCP context',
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
    const { sessionPath } = this.ensureSessionPaths(employeeId, sessionId, explicitSessionPath);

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
    const employeeId = context?.employeeId;

    if (!sessionId || !employeeId) {
      return {
        content: [
          {
            type: 'text',
            text: 'Missing sessionId/employeeId in MCP context',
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
    const { sessionPath } = this.ensureSessionPaths(employeeId, sessionId, explicitSessionPath);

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
      await this.remoteMcpSessionService.finalizeSession(employeeId, sessionId);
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
        employeeId,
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
      typeof executionMetadata.taskRunId === 'string';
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

  private async speechSettings(employeeId: string, sessionPath: string) {
    const agent = await this.agentService.getAgent(employeeId, { skipProviderHydration: true });
    if (!agent) throw Error('Speech employee unavailable');
    const system = await this.systemSettingsService.getSettings();
    const session = readSessionConfig(sessionPath);
    // Match chat admission: an explicit session provider inherits its agent's
    // connection, while a device/system selection inherits device settings.
    const connectionSettings = session?.modelConnectionSource === 'device' || session?.providerSource === 'system'
      ? system.providerSettings : agent.providerSettings;
    const useModelProxy = resolveModelProxyPreference({
      session: session?.providerSettings?.useModelProxy, agent: connectionSettings?.useModelProxy,
    });
    return {
      ...system.providerSettings, ...agent.providerSettings, ...session?.providerSettings,
      useModelProxy, chatEndpointId: useModelProxy ? connectionSettings?.chatEndpointId : undefined,
    };
  }

  private async handleNarrate(
    args: Record<string, any>, context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const action = 'narrate';
    const failure = (message: string): CallToolResult => ({
      isError: true, content: [{ type: 'text', text: JSON.stringify({ action, success: false, message }) }],
    });
    if (!context?.employeeId || !context.sessionId) return failure('Narration requires an active employee chat.');
    const { employeeId, sessionId } = context;
    const { narrate, NarrationError } = await import('../../../voice/narration-service');
    const signal = context.abortSignal ?? new AbortController().signal;
    let outputPath: string | undefined;
    try {
      signal.throwIfAborted();
      const storage = container.resolve(FileStorageManager);
      const root = resolveSessionPath(storage, { employeeId, sessionId, ensureDirectory: true });
      const relative = `speech/narration-${randomUUID()}.wav`;
      outputPath = path.join(root, relative);
      await fs.promises.mkdir(path.dirname(outputPath), { recursive: true, mode: 0o700 });
      let binding: string | undefined;
      const result = await narrate(args, {
        storage, employeeId, outputPath, signal,
        voiceSettings: () => this.speechSettings(employeeId, root),
        readOpenAIKey: async () => {
          const { narrationAuthorization, narrationEndpoint } = await import('../../../voice/openai-narration');
          const endpoint = narrationEndpoint(employeeId);
          const owner = await currentModelOwner(storage);
          const identity = JSON.stringify([endpoint, owner.ownerId, owner.sessionId]);
          if (binding && binding !== identity) throw Error('Narration configuration changed');
          binding = identity;
          const settings = await this.systemSettingsService.getSettings();
          return narrationAuthorization(settings.providerSettings?.customEndpoints ?? [], endpoint, owner.ownerId);
        },
      });
      signal.throwIfAborted();
      const sessionAssetUri = `/session-assets/${encodeURIComponent(employeeId)}/${encodeURIComponent(sessionId)}/${relative}`;
      return { content: [{ type: 'text', text: JSON.stringify({
        action, success: true, ...result, fallback: false, sessionAssetUri,
        message: 'Private AI narration saved. Compare the take to the script and disclose AI narration to listeners.',
      }) }] };
    } catch (error) {
      if (outputPath) await fs.promises.rm(outputPath, { force: true }).catch(() => {});
      return failure(signal.aborted ? 'Narration cancelled.' :
        error instanceof NarrationError ? error.message : 'Could not export narration. No fallback was used.');
    }
  }

  private async handleSpeak(
    args: Record<string, any>, context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    if (typeof args.text !== 'string' || !args.text.trim() || args.text.length > 8000 ||
        !context?.employeeId || !context.sessionId) {
      return { isError: true, content: [{ type: 'text', text: 'Speech requires an active employee chat and 1–8000 characters of text.' }] };
    }
    const employeeId = context.employeeId, sessionId = context.sessionId;
    const storage = container.resolve(FileStorageManager);
    const sessionPath = resolveSessionPath(storage, { employeeId, sessionId, ensureDirectory: true });
    const relativePath = `speech/speak-${randomUUID()}.wav`;
    const outputPath = path.join(sessionPath, relativePath);
    try {
      const settings = await this.speechSettings(employeeId, sessionPath);
      const { speakOnDevice } = await import('../../../voice/device-speech-service');
      await fs.promises.mkdir(path.dirname(outputPath), { recursive: true });
      const result = await speakOnDevice({
        storage, employeeId, sessionId, text: args.text.trim(),
        settings,
        outputPath, signal: context.abortSignal ?? new AbortController().signal,
      });
      const sessionAssetUri = buildSessionAssetUri(`agents/${employeeId}/sessions/${sessionId}/${relativePath}`);
      return { content: [{ type: 'text', text: JSON.stringify({
        action: 'speak', success: true, ...result, sessionAssetUri,
        message: 'Speech playback completed on this device.',
      }) }] };
    } catch {
      await fs.promises.rm(outputPath, { force: true }).catch(() => {});
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({
        action: 'speak', success: false,
        message: context.abortSignal?.aborted ? 'Device speech was cancelled.' : 'Device speech could not complete.',
      }) }] };
    }
  }

  private async handlePlayAudio(
    args: Record<string, any>,
    context?: ToolExecutionContext
  ): Promise<CallToolResult> {
    const filePath = args?.path;
    const copyToSession = args?.copy_to_session ?? true;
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
    const employeeId = context?.employeeId;
    if (!sessionId || !employeeId) {
      return {
        content: [{ type: 'text', text: 'An active agent session is required for audio playback.' }],
        isError: true,
      };
    }
    let sessionAssetUri: string | undefined;

    // Copy to session folder if requested (for remote playback)
    if (copyToSession && sessionId) {
      try {
        const sessionPath = resolveSessionPath(container.resolve(FileStorageManager), {
          employeeId,
          sessionId,
          ensureDirectory: true,
        });
        const relativePath = copyAudioPlaybackAsset(expandedPath, sessionPath);
        sessionAssetUri = buildSessionAssetUri(
          `agents/${employeeId}/sessions/${sessionId}/${relativePath}`
        );
      } catch (err) {
        console.warn('[SystemToolsProvider] Failed to copy audio to session:', err);
        return {
          content: [
            { type: 'text', text: 'Could not prepare the audio file for browser/mobile playback.' },
          ],
          isError: true,
        };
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
        playbackId: randomUUID(),
        title: path.basename(expandedPath),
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
        employeeId,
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
        await this.liveStreamService.publishEvent(employeeId, sessionId, snapshot);
        await this.liveStreamService.persistStreamSnapshot({
          employeeId,
          sessionId,
          streamId,
          streamType: 'file',
          snapshot,
        });
      } catch (error) {
        console.warn('[SystemToolsProvider] Failed to publish play_audio live stream:', error);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify({
              action: 'play_audio',
              success: false,
              sessionAssetUri,
              message: 'Audio was saved, but its player could not be published. Open the session asset link or retry.',
            }),
          }],
          isError: true,
        };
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
            message: `Audio ready: ${path.basename(expandedPath)}${rangeInfo}. Tap Play in the audio preview if playback does not start.`,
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
    const employeeId = context?.employeeId;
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
        employeeId,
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
    const employeeId = context?.employeeId;

    try {
      const result = await this.audioRecordingService.stopRecording(sessionId);
      const sessionAssetUri =
        typeof result.sessionAssetUri === 'string' && result.sessionAssetUri.trim().length > 0
          ? result.sessionAssetUri.trim()
          : undefined;

      // Publish a file live stream so the stream dock renders an audio player.
      if (employeeId && sessionAssetUri) {
        const now = Date.now();
        const sanitizeForPath = (value: string): string => value.replace(/[^a-zA-Z0-9_-]+/g, '_');
        const streamId = sanitizeForPath(
          `audio-recording-${result.recordingId}-${path.basename(sessionAssetUri)}-${now.toString(36)}`
        );
        const frame: VisualFrame = { type: 'visual', path: sessionAssetUri, timestamp: now };
        const snapshot: LiveStream = {
          streamId,
          sessionId,
          employeeId,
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
          await this.liveStreamService.publishEvent(employeeId, sessionId, snapshot);
          await this.liveStreamService.persistStreamSnapshot({
            employeeId,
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
    const employeeId = context?.employeeId || 'root-agent';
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
        const sessionPath = resolveSessionPath(container.resolve(FileStorageManager), {
          employeeId,
          sessionId,
          ensureDirectory: true,
        });
        const artifactsDir = path.join(sessionPath, 'artifacts');
        fs.mkdirSync(artifactsDir, { recursive: true });

        const filename = path.basename(expandedPath);
        const destPath = path.join(artifactsDir, filename);
        fs.copyFileSync(expandedPath, destPath);

        sessionAssetUri = buildSessionAssetUri(
          `agents/${employeeId}/sessions/${sessionId}/artifacts/${filename}`
        );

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
            `agents/${employeeId}/sessions/${sessionId}/artifacts/${subFileName}`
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
          employeeId,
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
          await this.liveStreamService.publishEvent(employeeId, sessionId, snapshot);
          await this.liveStreamService.persistStreamSnapshot({
            employeeId,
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
    const employeeId = context?.employeeId;
    if (!sessionId || !employeeId) {
      return {
        content: [
          { type: 'text', text: JSON.stringify({ action: 'set_chat_title', success: false }) },
        ],
        isError: true,
      };
    }

    const explicitSessionPath = this.resolveExplicitSessionPathFromContext(context);
    const { sessionPath } = this.ensureSessionPaths(employeeId, sessionId, explicitSessionPath);
    let coverImageAssetUri: string | null | undefined;
    if (Object.prototype.hasOwnProperty.call(args, 'cover_image')) {
      if (args.cover_image === null) {
        coverImageAssetUri = null;
      } else if (
        typeof args.cover_image === 'string' &&
        args.cover_image.startsWith('/session-assets/')
      ) {
        try {
          const source = resolveSessionImageAsset({
            assetUri: args.cover_image,
            employeeId,
            sessionId,
            agentSessionPath: sessionPath,
          });
          if (!source) throw new Error('Choose an image asset from this chat.');
          coverImageAssetUri = await saveChatCoverImage({
            sourceImagePath: source.assetPath,
            employeeId,
            sessionId,
            sessionPath,
          });
        } catch (error) {
          return this.createErrorResult(
            `Unable to set chat cover: ${error instanceof Error ? error.message : String(error)}`
          );
        }
      } else {
        return this.createErrorResult('cover_image must be an image URI from this chat, or null.');
      }
    }
    const createTask = args.createTask === true;
    let linkedTaskId: string | undefined;
    let linkedTicketId: string | undefined;
    let linkedTicketNumber: number | undefined;
    const sessionConfig = readSessionConfig(sessionPath);
    const appliedTitle = (await updateSessionTitle(sessionPath, title)) ?? title;
    // The local title is already saved. Publish it even if task allocation fails.
    setSessionTitle(sessionId, appliedTitle);
    emitEventToSession(sessionId, {
      type: 'session_title_updated',
      title: appliedTitle,
      timestamp: new Date().toISOString(),
    });
    if (createTask) {
      const taskMetadata = await this.taskService.ensureTaskForChatSession({
        sessionId,
        employeeId,
        title: appliedTitle,
        requestedByEmail:
          typeof sessionConfig?.remoteAuth?.userEmail === 'string'
            ? sessionConfig.remoteAuth.userEmail
            : undefined,
      });
      linkedTaskId = taskMetadata?.taskId;
      linkedTicketId = taskMetadata?.ticketId;
      linkedTicketNumber = taskMetadata?.ticketNumber;
      if (linkedTaskId && (await this.taskService.getTaskForLifecycle(linkedTaskId))?.kind === 'chat') {
        await this.taskService.updateTask(linkedTaskId, { kind: 'task' });
      }
    } else {
      const linkedTask = await this.taskService.resolveTaskBySessionId(sessionId);
      linkedTaskId = linkedTask?.id;
      linkedTicketId = linkedTask?.ticketId;
      linkedTicketNumber = linkedTask?.ticketNumber;
    }

    const configPath = path.join(sessionPath, 'session-config.json');
    await patchSessionConfigFile(configPath, () => ({
      ...(coverImageAssetUri !== undefined ? { coverImageAssetUri } : {}),
      ...(linkedTaskId ? { taskId: linkedTaskId } : {}),
      ...(linkedTicketId ? { ticketId: linkedTicketId } : {}),
      ...(linkedTicketNumber ? { ticketNumber: linkedTicketNumber } : {}),
      updatedAt: new Date().toISOString(),
    }));

    setSessionTitle(sessionId, appliedTitle);
    await this.taskService
      .syncChatSessionTaskMetadata(sessionId, { title: appliedTitle, renameChatTask: true })
      .catch(error => {
        console.warn('[SystemTools] Failed to sync chat task title:', error);
        return null;
      });
    emitEventToSession(sessionId, {
      type: 'session_title_updated',
      title: appliedTitle,
      ...(coverImageAssetUri !== undefined ? { coverImageAssetUri } : {}),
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
      coverImageAssetUri: readSessionConfig(sessionPath)?.coverImageAssetUri ?? null,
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
        'Task agents cannot stop their own durable session. Keep unfinished work pending; session lifecycle is managed by the runtime.'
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
      const targetEmployeeId = context?.employeeId ?? 'root-agent';
      const { sessionPath } = this.ensureSessionPaths(targetEmployeeId, sessionId);
      await persistSessionTerminalState(sessionId, 'stopped', { employeeId: targetEmployeeId });
      await updateSessionAgentMode(sessionPath, { autoApproveTools: false });
      setSessionAutoApproveTools(sessionId, false);

      const release = await releaseProviderInvocationsForSession(sessionId, {
        reason: 'stop_session',
        pausedByUser: true,
        cancelRunIfTaskMissing: true,
      });
      // A provider can outlive its in-memory/persisted invocation lease across an
      // API restart or rollout. The chat stop route already sweeps those resident
      // process trees; keep the p1_system fallback equally authoritative so a UI
      // fallback cannot report success while Codex is still running.
      const stoppedResidentTrees = await coldStopResidentProviderProcessesForSession(sessionId);
      if (!release.success && release.remainingPids.length > 0 && stoppedResidentTrees === 0) {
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
            stoppedResidentTrees,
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

    const employeeId = context?.employeeId || 'root-agent';
    const sessionId = targetSessionId || context?.sessionId;

    try {
      if (action === 'approve') {
        // An agent's own approve action never covers saved-password entry. A person
        // on an authenticated remote session still may.
        await this.toolApprovalService.ensureStorageLoaded();
        const held = typeof toolExecutionId === 'string' ? this.toolApprovalService.getPendingApproval(toolExecutionId) : undefined;
        // A request that cannot be found is refused here, not passed on.
        if (!held)
          return { content: [{ type: 'text', text: 'That approval request was not found.' }], isError: true };
        if (context?.isRemoteSession !== true && isSavedCredentialApproval(held))
          return { content: [{ type: 'text', text: SAVED_CREDENTIAL_APPROVAL_REFUSAL }], isError: true };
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
              : `${employeeId}:${toolExecutionId}`) || `${employeeId}:${toolExecutionId}`;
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

        const result = await this.agentService.approvePendingTool(
          employeeId,
          toolExecutionId,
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
        // MCP decisions belong to the executing agent. The authenticated UI/user
        // transport keeps its existing human rejection path; reason text grants no identity.
        const author = (context?.source === 'mcp_stdio' || context?.source === 'mcp-stdio') && context.employeeId
          ? await this.agentService.getAgent(context.employeeId)
          : null;
        await this.agentService.rejectPendingTool(
          employeeId,
          toolExecutionId,
          typeof reason === 'string' ? reason : undefined,
          author ? { rejectionSource: { kind: 'agent', id: author.id, displayName: author.name ?? author.id } } : undefined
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

  private toTrimmedString(value: unknown): string | null {
    if (typeof value !== 'string') {
      return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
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

  private async searchMemories(args: Record<string, any>): Promise<CallToolResult> {
    const employeeId = this.toTrimmedString(args.employeeId);
    const query = this.toTrimmedString(args.query);
    if (!employeeId) {
      return {
        content: [{ type: 'text', text: 'employeeId is required for memory search' }],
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
    const queryLower = query.toLowerCase();
    const queryTokens = this.tokenizeMemoryQuery(query);
    const results: MemorySearchResultEntry[] = [];
    const addCandidate = (entry: MemorySearchResultEntry): void => {
      if (entry.score > 0) results.push(entry);
    };

    if (sourceFilterRaw === 'all' || sourceFilterRaw === 'global') {
      const globalMemoryText = await readAgentMemories(employeeId).catch(() => null);
      if (globalMemoryText) {
        const lines = globalMemoryText
          .split('\n')
          .map(line => line.trim().replace(/^[-*]\s+/, ''))
          .filter(Boolean);
        for (const line of lines) {
          const score = this.scoreMemoryCandidate(queryLower, queryTokens, line, 'global memory');
          addCandidate({ source: 'global', content: line, score });
        }
      }
    }

    if (sourceFilterRaw === 'all' || sourceFilterRaw === 'app') {
      const appMemories = await appMemoryService.getAllAppMemories(employeeId).catch(() => ({}));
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
          });
        }
      }
    }

    if (sourceFilterRaw === 'all' || sourceFilterRaw === 'website') {
      const websiteMemories = await websiteMemoryService
        .getAllWebsiteMemories(employeeId)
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
        if (match.employeeId !== employeeId) {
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
        });
      }
    }

    results.sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      const aTs = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
      const bTs = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
      return bTs - aTs;
    });

    const sliced = results.slice(0, limit);
    const data = {
      success: true,
      operation: 'searched',
      employeeId,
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
      const { employeeId, appId } = args;
      if (!employeeId) {
        return {
          content: [{ type: 'text', text: 'employeeId is required' }],
          isError: true,
        };
      }
      if (appId) {
        const memories = await appMemoryService.getAppMemories(employeeId, appId);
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
      const allMemories = await appMemoryService.getAllAppMemories(employeeId);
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
      const { employeeId, appId } = args;
      if (!employeeId) {
        return {
          content: [{ type: 'text', text: 'employeeId is required' }],
          isError: true,
        };
      }
      if (!appId) {
        return {
          content: [{ type: 'text', text: 'appId is required' }],
          isError: true,
        };
      }
      const memories = await appMemoryService.getAppMemories(employeeId, appId);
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
      const { employeeId, appId, content } = args;
      if (!employeeId) {
        return {
          content: [{ type: 'text', text: 'employeeId is required' }],
          isError: true,
        };
      }
      if (!appId || !content) {
        return {
          content: [{ type: 'text', text: 'appId and content are required' }],
          isError: true,
        };
      }
      const memory = await appMemoryService.createAppMemory(employeeId, appId, content);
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
      const { employeeId, appId, memoryId, content } = args;
      if (!employeeId) {
        return {
          content: [{ type: 'text', text: 'employeeId is required' }],
          isError: true,
        };
      }
      if (!appId || !memoryId || !content) {
        return {
          content: [{ type: 'text', text: 'appId, memoryId, and content are required' }],
          isError: true,
        };
      }
      const memory = await appMemoryService.updateAppMemory(employeeId, appId, memoryId, content);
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
      const { employeeId, appId, memoryId } = args;
      if (!employeeId) {
        return {
          content: [{ type: 'text', text: 'employeeId is required' }],
          isError: true,
        };
      }
      if (!appId || !memoryId) {
        return {
          content: [{ type: 'text', text: 'appId and memoryId are required' }],
          isError: true,
        };
      }
      const success = await appMemoryService.deleteAppMemory(employeeId, appId, memoryId);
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
      const { employeeId, domain } = args;
      if (!employeeId) {
        return {
          content: [{ type: 'text', text: 'employeeId is required' }],
          isError: true,
        };
      }
      if (domain) {
        const memories = await websiteMemoryService.getWebsiteMemories(employeeId, domain);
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
      const allMemories = await websiteMemoryService.getAllWebsiteMemories(employeeId);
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
      const { employeeId, domain } = args;
      if (!employeeId) {
        return {
          content: [{ type: 'text', text: 'employeeId is required' }],
          isError: true,
        };
      }
      if (!domain) {
        return {
          content: [{ type: 'text', text: 'domain is required' }],
          isError: true,
        };
      }
      const memories = await websiteMemoryService.getWebsiteMemories(employeeId, domain);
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
      const { employeeId, domain, content } = args;
      if (!employeeId) {
        return {
          content: [{ type: 'text', text: 'employeeId is required' }],
          isError: true,
        };
      }
      if (!domain || !content) {
        return {
          content: [{ type: 'text', text: 'domain and content are required' }],
          isError: true,
        };
      }
      const memory = await websiteMemoryService.createWebsiteMemory(employeeId, domain, content);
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
      const { employeeId, domain, memoryId, content } = args;
      if (!employeeId) {
        return {
          content: [{ type: 'text', text: 'employeeId is required' }],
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
        employeeId,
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
      const { employeeId, domain, memoryId } = args;
      if (!employeeId) {
        return {
          content: [{ type: 'text', text: 'employeeId is required' }],
          isError: true,
        };
      }
      if (!domain || !memoryId) {
        return {
          content: [{ type: 'text', text: 'domain and memoryId are required' }],
          isError: true,
        };
      }
      const success = await websiteMemoryService.deleteWebsiteMemory(employeeId, domain, memoryId);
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

  private async runBoundedResponseRelay(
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
      employeeId?: string;
      agentName?: string;
      attachments?: EmailRelayAttachment[];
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
      if (
        !resolvedAgentName &&
        typeof options?.employeeId === 'string' &&
        options.employeeId.trim().length > 0
      ) {
        try {
          const employeeManagementService = container.resolve(EmployeeManagementService);
          const agent = await employeeManagementService.getAgent(options.employeeId.trim());
          resolvedAgentName = agent?.name?.trim() || options.employeeId.trim();

        } catch {
          resolvedAgentName = options.employeeId.trim();
        }
      }
      const workspaceLink =
        typeof options?.employeeId === 'string' && options.employeeId.trim().length > 0
          ? await emailRelayService.createDeviceLink(options.employeeId).catch(() => null)
          : null;
      const auditLink =
        typeof options?.employeeId === 'string' && options.employeeId.trim().length > 0
          ? await emailRelayService
              .createAuditLink(options.employeeId, sessionId, { workspaceUrl: workspaceLink })
              .catch(() => null)
          : null;
      const result = await emailRelayService.postSessionMessage(sessionId, markdownMessage, {
        attachments: options?.attachments,
        auditLink,
        auditLinkLabel: options?.auditLinkLabel,
        agentName: resolvedAgentName || undefined,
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

  private normalizeFinalResponseAttachments(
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
          'attachments must be an array of objects with either a local path or a URL in a final response.',
      };
    }

    const sessionId =
      typeof context?.sessionId === 'string' && context.sessionId.trim().length > 0
        ? context.sessionId.trim()
        : null;
    const employeeId =
      typeof context?.employeeId === 'string' && context.employeeId.trim().length > 0
        ? context.employeeId.trim()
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

      if (!sessionId || !employeeId) {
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

      const sessionPath = resolveSessionPath(container.resolve(FileStorageManager), {
        employeeId,
        sessionId,
        ensureDirectory: true,
      });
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


  // System tools don't need setup - no setup methods implemented
}
