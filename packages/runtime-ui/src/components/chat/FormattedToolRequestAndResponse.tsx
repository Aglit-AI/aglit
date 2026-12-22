import { useSessionConversationStore } from '../../stores/sessionConversationStore';
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { memo, useEffect, useMemo, useState } from 'react';
import { Monitor } from 'lucide-react';
import { getNativeActionExecutions } from './shared/nativeActionExecutions';
import { NativeActionPreview } from './tool-previews/NativeActionPreview';

import {
  LiveStream,
  ToolExecutionRecord,
  TypedToolId,
  ToolInput,
  VisualFrame,
  deriveStreamTitle,
  getDefaultAppName,
} from '@aglit-ai/types';

import { isTerminalStream, useLiveStreamStore } from '../../stores/liveStreamStore';
import { useToolPresentationStore } from '../../stores/toolPresentationStore';
import { ApprovalRequestFallback, buildSafeApprovalRequestRows } from './ApprovalRequestFallback';
import { resolveDesktopPlatformIconDataUri } from './shared/DesktopPlatformIcon';
import { isToolExecutionHiddenFromPill } from './shared/ToolExecutionPill';
import {
  ToolPreviewPresentationProvider,
  useToolPreviewPresentation,
} from './shared/ToolPreviewPresentation';
import { buildExecuteToolsChildren } from './shared/executeToolsModel';
import { resolveTodoAction } from './shared/todoActions';
import { resolveToolDetailExecution } from './shared/toolDetailExecution';
import { resolveViewedToolPreviewExecution } from './shared/viewedToolPreviewExecution';
import {
  BrowserJavaScriptPreview,
  BrowserJavaScriptResponsePreview,
  FileDeletePreview,
  FileUpdatePreview,
  FileWritePreview,
  TerminalActionTimelinePreview,
  TerminalSessionListPreview,
  getLanguageFromPath,
} from './tool-previews';
import { extractPatchFilePath } from './live-stream/SplitDiffPreview';
import { ChatResultPreview } from './tool-previews/ChatResultPreview';
import { EmployeeActionPreview } from './tool-previews/EmployeeActionPreview';
import { ToolSchemaPreview } from './tool-previews/ToolSchemaPreview';
import { GoalPreview, PendingRequestsPreview, DeviceDiscoveryPreview, PdfResultPreview } from './tool-previews/StructuredActivityPreview';
import { readTerminalCloseResult } from './tool-previews/terminal-action-preview';
import { EmployeeRosterPreview } from './tool-previews/EmployeeRosterPreview';
import { StandardToolPreview } from './tool-previews/StandardToolPreview';
import { PipelinePreview } from './tool-previews/PipelinePreview';
import { ProjectActionPreview, projectActionOf } from './tool-previews/ProjectActionPreview';
import { toolResultImage } from './tool-previews/toolResultImage';
import {
  StandardVisualActionPreview,
  isStandardVisualAction,
} from './tool-previews/StandardVisualActionPreview';
import { TimelinePreview } from './tool-previews/TimelinePreview';
import { focusLiveStreamPreviewTarget } from './tool-previews/preview-focus';
import { SystemPromptPreview } from './tool-previews/SystemPromptPreview';
import { ExpandableSecureImage } from '../shared/ExpandableSecureMedia';
import {
  TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_CLASS,
  useIsTimelineToolPreview,
  useTimelineToolPreview,
} from './tool-previews/TimelineToolPreviewContext';
import {
  readableToolSummary,
  resolveToolResponseFallbackSummary,
  resolveToolResponsePreviewSummary,
} from './tool-previews/readable-tool-summary';
import type { ToolResponseProps } from './tools/shared';
import { normalizeToolIdentifier } from './toolIdentifiers';
// New tool components - organized by provider and request/response
import {
  // System (todos + wait)
  AddTodosRequest,
  AddTodosResponse,
  // Browser
  CameraResponse,
  // System (publishing)
  CreateApiKeyRequest,
  CreateApiKeyResponse,
  // System (tasks)
  CreateOrUpdateTaskRequest,
  CreateOrUpdateTaskResponse,
  // System (tools and MCP)
  // System (custom tools)
  CustomToolRequest,
  CustomToolResponse,
  DeleteTaskRequest,
  DeleteTaskResponse,
  // Desktop
  ExecuteToolsRequest,
  ExecuteToolsResponse,
  // File
  FileImageAnalyzeRequest,
  FileImageAnalyzeResponse,
  FileImageToTextRequest,
  FileImageToTextResponse,
  FileOpenRequest,
  FileOpenResponse,
  FileSearchRequest,
  FileSearchResponse,
  FileViewRequest,
  FileViewResponse,
  FinalizeMessageRequest,
  FinalizeMessageResponse,
  InitializeTaskRequest,
  InitializeTaskResponse,
  InspectTaskRunsRequest,
  InspectTaskRunsResponse,
  // System (agents)
  // System (browser profiles)
  ListTasksRequest,
  ListTasksResponse,
  // System (terminal profiles)
  ListToolsRequest,
  ListToolsResponse,
  MarkTodoDoneRequest,
  MarkTodoDoneResponse,
  MobileDeviceRequest,
  MobileDeviceResponse,
  PhotosRequest,
  PhotosResponse,
  PreviewAgentRequest,
  PreviewAgentResponse,
  PublishPublicChatRequest,
  PublishPublicChatResponse,
  SpeakRequest,
  SpeakResponse,
  UnpublishPublicChatRequest,
  UnpublishPublicChatResponse,
  // System (system)
  UpdateSystemRequest,
  UpdateSystemResponse,
  ViewSessionRequest,
  ViewTaskRequest,
  ViewTaskResponse,
  ViewTodosRequest,
  ViewTodosResponse,
  WaitRequest,
  WaitResponse,
} from './tools';
import { ToolPreviewBodyProvider, ToolPreviewHeader } from './tools/components/ToolPreviewHeader';
import { hasVisiblePhotosRequestContent } from './tools/photosShared';
import { hasRenderableCustomToolRequest } from './tools/request/system/CustomToolRequest';
import { ComputerMetricsResponse } from './tools/response/system/ComputerMetricsResponse';
import { PauseUntilTaskPreview } from './tools/response/system/PauseUntilTaskPreview';
import {
  TaskAssignmentPreview,
  isTaskAssignment,
} from './tools/response/system/TaskAssignmentPreview';
import { extractTypedOutput } from './tools/shared';
import { TaskMessagePreview, isTaskMessage } from './tools/response/system/TaskMessagePreview';
import { useVisibleFilePreviewExecution } from './useVisibleFilePreviewExecution';
import {
  computeClickOverlay,
  resolveToolPreviewFrame,
  resolveToolPreviewMetadata,
} from './utils/toolPreview';

interface FormattedToolRequestAndResponseProps {
  execution: ToolExecutionRecord;
  showRequest?: boolean;
  showResponse?: boolean;
  sessionId?: string | null;
  preferImageOnly?: boolean;
  /** When true, hides live stream previews in tool-specific components (for use in dialogs with separate stream view) */
  hideStreamPreview?: boolean;
  /** Show safe generic request fields when an approval has no specialized renderer. */
  showApprovalFallback?: boolean;
  /** Chat timeline already presents tool identity and reason outside the artifact. */
  showHeader?: boolean;
}

const EMPTY_STREAMS: LiveStream[] = [];

// Helper to extract screenshot URL from result
const extractScreenshotUrl = (
  result: unknown,
  metadata?: Record<string, unknown>
): string | undefined => {
  const resolveCandidate = (candidate: unknown): string | undefined => {
    if (typeof candidate !== 'string') {
      return undefined;
    }
    const trimmed = candidate.trim();
    if (!trimmed) {
      return undefined;
    }
    if (
      /^data:image\//i.test(trimmed) ||
      /^https?:\/\//i.test(trimmed)
    ) {
      return trimmed;
    }
    return resolveSessionAssetSrc([trimmed]) ?? undefined;
  };

  if (metadata) {
    const metadataResult =
      metadata.result && typeof metadata.result === 'object'
        ? (metadata.result as Record<string, unknown>)
        : undefined;
    const beforeFrame = metadata.beforeFrame as Record<string, unknown> | undefined;
    const afterFrame = metadata.afterFrame as Record<string, unknown> | undefined;
    const latestFrame = metadata.latestFrame as Record<string, unknown> | undefined;
    const firstWindow = Array.isArray(metadata.windows)
      ? (metadata.windows[0] as Record<string, unknown> | undefined)
      : undefined;
    const candidates = [
      afterFrame?.path,
      latestFrame?.path,
      beforeFrame?.path,
      metadata.capturePath,
      metadata.screenshotPath,
      metadata.latestScreenshot,
      metadata.sessionAssetUri,
      metadata.thumbnailPath,
      metadataResult?.capturePath,
      metadataResult?.sessionAssetUri,
      metadataResult?.screenshotPath,
      firstWindow?.screenshotUri,
      firstWindow?.sessionAssetUri,
      firstWindow?.screenshotPath,
      (metadata._meta as Record<string, unknown>)?.screenshotPath,
      (metadata._meta as Record<string, unknown>)?.sessionAssetUri,
    ];
    for (const candidate of candidates) {
      const resolved = resolveCandidate(candidate);
      if (resolved) return resolved;
    }
  }

  if (result && typeof result === 'object') {
    const r = result as Record<string, unknown>;
    const meta = r._meta as Record<string, unknown> | undefined;
    const firstResultWindow = Array.isArray(r.windows)
      ? (r.windows[0] as Record<string, unknown> | undefined)
      : undefined;

    if (Array.isArray(meta?.displays)) {
      const firstDisplay = meta.displays[0] as Record<string, unknown> | undefined;
      const screenshot = firstDisplay?.screenshot as Record<string, unknown> | undefined;
      if (screenshot?.screenshotPath) {
        const resolved = resolveSessionAssetSrc([screenshot.screenshotPath as string]);
        if (resolved) return resolved;
      }
    }

    const resultCandidates = [
      meta?.screenshotPath,
      meta?.sessionAssetUri,
      r.screenshotPath,
      r.sessionAssetUri,
      r.screenshot,
      (r.metadata as Record<string, unknown>)?.screenshotPath,
      firstResultWindow?.screenshotUri,
      firstResultWindow?.sessionAssetUri,
      firstResultWindow?.screenshotPath,
    ];

    for (const candidate of resultCandidates) {
      const resolved = resolveCandidate(candidate);
      if (resolved) return resolved;
    }
  }

  return toolResultImage(result);
};

function InspectTaskRunsRequestFromResult({ args, result, _meta }: ToolResponseProps) {
  const taskRunOutput = extractTypedOutput<{
    task?: { name?: string; description?: string; status?: string };
    run?: { status?: string; summary?: string };
    durable_state?: { status?: string; condition_label?: string | null };
  }>(result, _meta);
  return (
    <InspectTaskRunsRequest
      args={{
        ...args,
        taskName: taskRunOutput?.task?.name,
        taskDescription: taskRunOutput?.task?.description,
        taskStatus:
          taskRunOutput?.durable_state?.status ??
          taskRunOutput?.run?.status ??
          taskRunOutput?.task?.status,
        runSummary: taskRunOutput?.run?.summary,
        waitingFor: taskRunOutput?.durable_state?.condition_label,
      }}
    />
  );
}

// Uniform actions share one request/response mapping in every presentation surface.
type ActionPresentation = {
  request: React.ComponentType<ToolResponseProps>;
  response: React.ComponentType<ToolResponseProps & { proofPreview?: React.ReactNode }>;
};
type InputAction<Input> = Input extends { action?: infer Action } ? Extract<Action, string> : never;
// Retired invocations remain renderable in saved histories; they are not callable actions.
type HistoricalPresentationActions = {
  p1_file: 'image_analyze' | 'image_to_text' | 'search';
  p1_system: 'create_api_key' | 'list_tools' | 'preview_agent' | 'respond_to_user' | 'speak';
};
type PresentationAction<Tool extends TypedToolId> = InputAction<ToolInput<Tool>> |
  (Tool extends keyof HistoricalPresentationActions ? HistoricalPresentationActions[Tool] : never);
type ActionPresentationRegistry = {
  [Tool in TypedToolId]?: Partial<Record<PresentationAction<Tool>, ActionPresentation>>;
};
const ACTION_PRESENTATIONS: ActionPresentationRegistry = {
  p1_chat: {
    publish: { request: PublishPublicChatRequest, response: PublishPublicChatResponse },
    unpublish: { request: UnpublishPublicChatRequest, response: UnpublishPublicChatResponse },
  },
  p1_file: {
    image_analyze: { request: FileImageAnalyzeRequest, response: FileImageAnalyzeResponse },
    image_to_text: { request: FileImageToTextRequest, response: FileImageToTextResponse },
    open: { request: FileOpenRequest, response: FileOpenResponse },
    search: { request: FileSearchRequest, response: FileSearchResponse },
    search_content: { request: FileSearchRequest, response: FileSearchResponse },
    search_paths: { request: FileSearchRequest, response: FileSearchResponse },
  },
  p1_system: {
    create_api_key: { request: CreateApiKeyRequest, response: CreateApiKeyResponse },
    list_tools: { request: ListToolsRequest, response: ListToolsResponse },
    preview_agent: { request: PreviewAgentRequest, response: PreviewAgentResponse },
    respond_to_user: { request: FinalizeMessageRequest, response: FinalizeMessageResponse },
    set_chat_title: { request: InitializeTaskRequest, response: InitializeTaskResponse },
    speak: { request: SpeakRequest, response: SpeakResponse },
    update: { request: UpdateSystemRequest, response: UpdateSystemResponse },
    wait: { request: WaitRequest, response: WaitResponse },
  },
  p1_task: {
    create: { request: CreateOrUpdateTaskRequest, response: CreateOrUpdateTaskResponse },
    update: { request: CreateOrUpdateTaskRequest, response: CreateOrUpdateTaskResponse },
    clone: { request: CreateOrUpdateTaskRequest, response: CreateOrUpdateTaskResponse },
    delete: { request: DeleteTaskRequest, response: DeleteTaskResponse },
    get: { request: ViewTaskRequest, response: ViewTaskResponse },
    list: { request: ListTasksRequest, response: ListTasksResponse },
    get_run: { request: InspectTaskRunsRequestFromResult, response: InspectTaskRunsResponse },
    list_runs: { request: InspectTaskRunsRequestFromResult, response: InspectTaskRunsResponse },
  },
  p1_todo: {
    add: { request: AddTodosRequest, response: AddTodosResponse },
    view: { request: ViewTodosRequest, response: ViewTodosResponse },
    mark_done: { request: MarkTodoDoneRequest, response: MarkTodoDoneResponse },
  },
};

const renderFallbackSummary = (
  title: string,
  isError = false,
  payload?: unknown
): React.ReactElement => (
  <StandardToolPreview
    fallbackTitle={title}
    isError={isError}
    summary={
      readableToolSummary(payload) ??
      (isError ? 'Failed' : 'Completed')
    }
  />
);

const toTrimmedString = (value: unknown): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return null;
};

const extractTextSummary = (result: unknown): string | undefined => {
  if (!result) {
    return undefined;
  }
  if (typeof result === 'string') {
    const trimmed = result.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof result === 'object') {
    const record = result as Record<string, unknown>;
    const content = record.content;
    if (typeof content === 'string') {
      const trimmed = content.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    if (Array.isArray(content)) {
      const textParts = content
        .map(entry => {
          if (typeof entry === 'string') {
            const trimmed = entry.trim();
            return trimmed.length > 0 ? trimmed : null;
          }
          if (entry && typeof entry === 'object') {
            const text = (entry as Record<string, unknown>).text;
            if (typeof text === 'string') {
              const trimmed = text.trim();
              return trimmed.length > 0 ? trimmed : null;
            }
          }
          return null;
        })
        .filter((value): value is string => Boolean(value));
      if (textParts.length > 0) {
        return textParts.join('\n\n');
      }
    }
    const text = record.text;
    if (typeof text === 'string' && text.trim().length > 0) {
      return text;
    }
  }
  return undefined;
};

const resolveExecutionToolId = (execution: ToolExecutionRecord): string => {
  const metadata =
    execution.metadata && typeof execution.metadata === 'object'
      ? (execution.metadata as Record<string, unknown>)
      : null;
  const normalizedToolName = normalizeToolIdentifier(execution.toolName);
  // Keep p1_custom executions on the custom renderer path even when metadata.resolvedToolId
  // points to a concrete custom tool id (e.g. custom_web_gmail).
  if (normalizedToolName === 'p1_custom') {
    return 'p1_custom';
  }
  // Route direct custom tool executions (custom_web_*, custom_app_*) to the custom renderer.
  if (normalizedToolName.startsWith('custom_')) {
    return 'p1_custom';
  }
  const resolvedCandidates = [metadata?.resolvedToolId, execution.toolId, execution.toolName];
  for (const candidate of resolvedCandidates) {
    const normalized = normalizeToolIdentifier(candidate);
    if (normalized) {
      return normalized;
    }
  }
  return execution.toolName;
};

export const hasFormattedView = (execution: ToolExecutionRecord): boolean => {
  return Boolean(resolveExecutionToolId(execution)?.trim());
};

/** System prompts have a safe structured preview before execution as well as image proof afterward. */
export const isSystemPromptRequest = (execution: ToolExecutionRecord | null): boolean =>
  Boolean(execution && ['p1_computer_use', 'p1_codex_computer'].includes(resolveExecutionToolId(execution)) &&
    ['inspect_system_prompt', 'respond_system_prompt'].includes(String(execution.arguments?.action ?? '')));

export const hasMeaningfulFormattedRequest = (execution: ToolExecutionRecord): boolean => {
  if (!hasFormattedView(execution)) {
    return false;
  }
  const executionToolId = resolveExecutionToolId(execution);
  if (executionToolId === 'p1_custom') {
    const args =
      execution.arguments && typeof execution.arguments === 'object'
        ? (execution.arguments as Record<string, unknown>)
        : {};
    return hasRenderableCustomToolRequest(args, resolveToolPreviewMetadata(execution));
  }
  if (executionToolId === 'p1_photos') {
    const args =
      execution.arguments && typeof execution.arguments === 'object'
        ? (execution.arguments as Record<string, unknown>)
        : {};
    return hasVisiblePhotosRequestContent(
      args,
      execution.result,
      resolveToolPreviewMetadata(execution)
    );
  }
  return true;
};

function FormattedToolRequestAndResponseComponent({
  execution,
  showResponse = true,
  sessionId = null,
  preferImageOnly = false,
  hideStreamPreview = false,
  showApprovalFallback = false,
}: FormattedToolRequestAndResponseProps): React.ReactElement | null {
  const presentation = useToolPreviewPresentation();
  const timelinePreview = useTimelineToolPreview();
  const resolvedToolId = resolveExecutionToolId(execution);
  const toolId = (
    resolvedToolId === 'p1_todo' || resolvedToolId.startsWith('p1_todo_')
      ? 'p1_todo'
      : resolvedToolId
  );
  const previewMeta = useMemo(() => resolveToolPreviewMetadata(execution), [execution]);
  // Restore the invocation contract once, before either request or response dispatch.
  const rawArgs = useMemo(() => {
    const savedArgs = execution.arguments || {};
    const action = savedArgs.action ?? previewMeta?.action ??
      extractTypedOutput<{ action?: string }>(execution.result, previewMeta)?.action;
    return action ? { ...savedArgs, action } : savedArgs;
  }, [execution.arguments, execution.result, previewMeta]);
  const args = useMemo(() => {
    if (!rawArgs || typeof rawArgs !== 'object') {
      return rawArgs;
    }
    const timelineArgs = { ...(rawArgs as Record<string, unknown>) };
    delete timelineArgs.x_aglit_ai_tool_reason;
    return timelineArgs;
  }, [rawArgs]);
  const result = execution.result;
  const argsRecord = useMemo(() => {
    if (args && typeof args === 'object') {
      return args as Record<string, any>;
    }
    return {};
  }, [args]);
  const rawNormalizedToolId = normalizeToolIdentifier(
    execution.metadata?.resolvedToolId || execution.toolId || execution.toolName
  );
  const normalizedToolId = toolId;
  const executeToolsChildExecutions = useMemo(() => {
    if (toolId !== 'p1_system' || argsRecord.action !== 'execute_tools') {
      return [] as ToolExecutionRecord[];
    }
    return buildExecuteToolsChildren(execution, 0, execution.timestamp ?? Date.now()).filter(
      child => !isToolExecutionHiddenFromPill(child)
    );
  }, [argsRecord.action, execution, toolId]);
  const executionEmployeeId =
    typeof execution.metadata?.employeeId === 'string' ? execution.metadata.employeeId : null;
  const executionSessionIdFromMetadata =
    typeof execution.metadata?.sessionId === 'string' ? execution.metadata.sessionId : null;
  const executionSessionId = sessionId ?? executionSessionIdFromMetadata;
  const todoProofOutput = toolId === 'p1_todo'
    ? extractTypedOutput<{ proof?: { id?: string; toolExecutionId?: string } }>(result, previewMeta)
    : null;
  const todoProofId = todoProofOutput?.proof?.toolExecutionId ?? todoProofOutput?.proof?.id;
  const todoProofExecution = useSessionConversationStore(state => {
    if (!executionSessionId || !todoProofId || todoProofId === execution.id) return null;
    const source = state.conversations[executionSessionId]?.toolExecutions.find(tool => tool.id === todoProofId);
    return source && normalizeToolIdentifier(source.toolId || source.toolName || '') !== 'p1_todo' ? source : null;
  });
  const storeSessionStreams = useLiveStreamStore(state =>
    executionSessionId ? (state.streams[executionSessionId] ?? null) : null
  );
  const storeLiveStreams = useMemo(
    () => (storeSessionStreams ? Object.values(storeSessionStreams) : EMPTY_STREAMS),
    [storeSessionStreams]
  );
  const effectiveLiveStreams = storeLiveStreams;
  const soleTerminalPreviewStreamId = useMemo(() => {
    const terminalStreams = effectiveLiveStreams.filter(isTerminalStream);
    return terminalStreams.length === 1 ? (terminalStreams[0]?.streamId ?? null) : null;
  }, [effectiveLiveStreams]);
  const effectiveResolveStreamById = useMemo(() => {
    return (streamId: string): LiveStream | null => {
      const trimmed = streamId.trim();
      if (!trimmed) {
        return null;
      }
      const state = useLiveStreamStore.getState();
      if (executionSessionId) {
        return state.streams[executionSessionId]?.[trimmed] ?? null;
      }
      for (const sessionStreams of Object.values(state.streams)) {
        const match = sessionStreams?.[trimmed];
        if (match) {
          return match;
        }
      }
      return null;
    };
  }, [executionSessionId]);
  const previewResolution = useMemo(() => {
    if (!normalizedToolId) {
      return null;
    }
    return resolveToolPreviewFrame({
      normalizedToolId,
      args: argsRecord,
      metadata: previewMeta,
      executionId: typeof execution.id === 'string' ? execution.id : null,
      streams: effectiveLiveStreams,
      resolveStreamById: effectiveResolveStreamById,
    });
  }, [
    normalizedToolId,
    argsRecord,
    previewMeta,
    execution.id,
    effectiveLiveStreams,
    effectiveResolveStreamById,
  ]);
  // When hideStreamPreview is true, don't resolve stream frames (for dialogs with separate stream view)
  const timelineFallbackFrame = useMemo<VisualFrame | null>(() => {
    if (!timelinePreview?.frameSrc) {
      return null;
    }
    return {
      type: 'visual',
      path: timelinePreview.frameSrc,
      timestamp: timelinePreview.frameTimestamp ?? Date.now(),
    };
  }, [timelinePreview?.frameSrc, timelinePreview?.frameTimestamp]);
  const resolvedPreviewFrame = hideStreamPreview
    ? null
    : (previewResolution?.frame ?? timelineFallbackFrame);
  const previewFrameExecutionKey =
    toTrimmedString(execution.id) ??
    toTrimmedString(execution.toolUseId) ??
    `${normalizedToolId}:${toTrimmedString(execution.timestamp) ?? ''}`;
  const [heldPreviewFrame, setHeldPreviewFrame] = useState<{
    executionKey: string;
    frame: VisualFrame;
  } | null>(null);

  useEffect(() => {
    if (!hideStreamPreview && resolvedPreviewFrame) {
      setHeldPreviewFrame({ executionKey: previewFrameExecutionKey, frame: resolvedPreviewFrame });
    }
  }, [hideStreamPreview, previewFrameExecutionKey, resolvedPreviewFrame]);

  const previewFrame = hideStreamPreview
    ? null
    : (resolvedPreviewFrame ??
      (heldPreviewFrame?.executionKey === previewFrameExecutionKey
        ? heldPreviewFrame.frame
        : null));
  const componentPreviewMeta = useMemo(() => {
    if (!previewFrame) {
      return previewMeta;
    }
    if (previewMeta?.afterFrame || previewMeta?.latestFrame || previewMeta?.frame) {
      return previewMeta;
    }
    return {
      ...(previewMeta ?? {}),
      // Populate every action-specific formatted preview with the shared resolver's best
      // persisted/live frame when the tool response did not carry its own proof frame.
      latestFrame: previewFrame,
    };
  }, [previewFrame, previewMeta]);
  const previewStream = hideStreamPreview ? null : (previewResolution?.stream ?? null);
  const previewStreamId = hideStreamPreview
    ? null
    : (previewResolution?.streamId ?? previewStream?.streamId ?? timelinePreview?.streamId ?? null);
  const previewStreamSessionId = hideStreamPreview
    ? null
    : (previewStream?.sessionId ?? timelinePreview?.streamSessionId ?? executionSessionId ?? null);
  const isBrowserToolPreview = normalizedToolId.startsWith('p1_browser');
  const previewWebsiteName = useMemo(() => {
    const displayName = toTrimmedString(previewMeta?.displayName);
    if (displayName && displayName.toLowerCase() !== 'browser') {
      return displayName;
    }
    return toTrimmedString(previewMeta?.website);
  }, [previewMeta?.displayName, previewMeta?.website]);
  const previewTabTitle = useMemo(() => {
    const candidates = [
      previewStream?.tabName,
      previewMeta?.tabName,
      previewStream?.windowName,
      previewMeta?.windowName,
      previewMeta?.title,
    ];
    for (const candidate of candidates) {
      const trimmed = toTrimmedString(candidate);
      if (trimmed) {
        return trimmed;
      }
    }
    return null;
  }, [
    previewMeta?.tabName,
    previewMeta?.title,
    previewMeta?.windowName,
    previewStream?.tabName,
    previewStream?.windowName,
  ]);
  const browserAction = toTrimmedString(argsRecord.action)?.toLowerCase() ?? null;
  const isWindowScopedBrowserPreview =
    isBrowserToolPreview &&
    (browserAction === 'list' ||
      browserAction === 'list_windows' ||
      browserAction === 'list_tabs' ||
      browserAction === 'open_tab');
  const hasTabScopedPreview =
    !isWindowScopedBrowserPreview &&
    Boolean(
      previewStream?.tabId ||
      previewMeta?.tabId ||
      previewMeta?.targetTabId ||
      previewStream?.tabName ||
      previewMeta?.tabName
    );
  const previewStreamLabel = hideStreamPreview
    ? null
    : (() => {
        if (isBrowserToolPreview && hasTabScopedPreview) {
          const primaryLabel =
            previewWebsiteName ??
            toTrimmedString(previewMeta?.displayName) ??
            toTrimmedString(previewStream?.appName) ??
            'Browser';
          if (previewTabTitle && previewTabTitle.toLowerCase() !== primaryLabel.toLowerCase()) {
            return `${primaryLabel}\n${previewTabTitle}`;
          }
          return primaryLabel;
        }
        if (previewStream) {
          return deriveStreamTitle(
            previewStream.appName,
            previewStream.windowName,
            previewStream.tabName
          );
        }
        return previewResolution?.metadataLabel ?? null;
      })();
  const previewStreamIcon = hideStreamPreview
    ? null
    : ((normalizedToolId.startsWith('p1_desktop')
        ? resolveDesktopPlatformIconDataUri(previewMeta?.platform)
        : null) ??
      previewResolution?.streamIcon ??
      previewStream?.appIcon ??
      null);

  const resultRecord =
    result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
  const resultEnvelopeMeta = (resultRecord?._meta as Record<string, unknown> | undefined) ?? null;
  const resultAssetEventMetadata = (
    resultEnvelopeMeta?.assetEvent as Record<string, unknown> | undefined
  )?.metadata as Record<string, unknown> | undefined;
  const previewAssetEventMetadata = (previewMeta?.assetEvent as Record<string, unknown> | undefined)
    ?.metadata as Record<string, unknown> | undefined;
  const assetEventMetadata = previewAssetEventMetadata ?? resultAssetEventMetadata;
  // Standard field names - all tools should use these, but older executions may
  // carry paths through result metadata or camelCase result fields.
  const filePath =
    toTrimmedString(args.file_path) ??
    toTrimmedString(args.filePath) ??
    toTrimmedString(args.path) ??
    toTrimmedString(args.assetPath) ??
    toTrimmedString(resultRecord?.filePath) ??
    toTrimmedString(resultRecord?.file_path) ??
    toTrimmedString(resultRecord?.path) ??
    toTrimmedString(resultRecord?.assetPath) ??
    toTrimmedString(resultRecord?.outputPath) ??
    toTrimmedString(resultEnvelopeMeta?.filePath) ??
    toTrimmedString(resultEnvelopeMeta?.file_path) ??
    toTrimmedString(resultEnvelopeMeta?.path) ??
    toTrimmedString(resultEnvelopeMeta?.assetPath) ??
    toTrimmedString(resultEnvelopeMeta?.resource_link) ??
    toTrimmedString(previewMeta?.filePath) ??
    toTrimmedString(previewMeta?.file_path) ??
    toTrimmedString(previewMeta?.path) ??
    toTrimmedString(previewMeta?.assetPath) ??
    toTrimmedString(previewMeta?.resource_link) ??
    toTrimmedString(assetEventMetadata?.filePath) ??
    toTrimmedString(assetEventMetadata?.path) ??
    undefined;
  const content =
    (args.content as string | undefined) ?? (args.target_content as string | undefined);
  const language = getLanguageFromPath(filePath);

  // Extract diff from result metadata (file_update tool stores it here)
  const resultMeta = useMemo(() => {
    if (!result || typeof result !== 'object') return null;
    const r = result as Record<string, unknown>;
    const meta = r._meta as Record<string, unknown> | undefined;
    const assetEvent = meta?.assetEvent as Record<string, unknown> | undefined;
    const metadata = assetEvent?.metadata as Record<string, unknown> | undefined;
    return metadata;
  }, [result]);

  const diff =
    (resultMeta?.diffText as string | undefined) ??
    (previewMeta?.diffText as string | undefined) ??
    (result && typeof result === 'object'
      ? ((result as Record<string, unknown>).diff as string | undefined)
      : undefined) ??
    (args.previewDiff as string | undefined) ??
    (args.diff as string | undefined);
  const fallbackTitle =
    toTrimmedString(previewMeta?.actionLabel) ??
    toTrimmedString(previewMeta?.displayName) ??
    'Tool activity';
  const fallbackReason =
    toTrimmedString(previewMeta?.toolReason) ??
    toTrimmedString(previewMeta?.reason) ??
    toTrimmedString(presentation?.reason);
  const fallbackRequest = (
    <ApprovalRequestFallback
      args={argsRecord}
      reason={fallbackReason}
    />
  );
  const fallbackImage = previewFrame && typeof previewFrame.path === 'string'
    ? (resolveSessionAssetSrc([previewFrame.path]) ?? extractScreenshotUrl(result, previewMeta))
    : extractScreenshotUrl(result, previewMeta);
  const fallbackResponse = fallbackImage ? (
    <ExpandableSecureImage src={fallbackImage} alt={fallbackTitle} dialogTitle={fallbackTitle}
      thumbnailMode={normalizedToolId === 'p1_terminal' ? 'terminal' : undefined}
      containerClassName={`w-full ${timelinePreview ? TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_CLASS : 'max-h-36'}`}
      className={`h-auto w-full bg-neutral-100 object-contain ${timelinePreview ? TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_CLASS : 'max-h-36'}`} />
  ) : renderFallbackSummary(
    fallbackTitle,
    execution.isError,
    execution.isError
      ? resolveToolResponsePreviewSummary(result, previewMeta?.result)
      : resolveToolResponseFallbackSummary(
          result,
          previewMeta?.result,
          execution.metadata?.isExecuting === true
        )
  );

  const legacyFileActionByToolId: Record<string, string> = {
    p1_file_view: 'view',
    p1_file_read: 'view',
    p1_file_write: 'write',
    p1_file_update: 'update',
    p1_file_delete: 'delete',
    p1_file_search: 'search',
    p1_file_search_paths: 'search_paths',
    p1_file_search_content: 'search_content',
    p1_file_open: 'open',
    p1_file_patch: 'patch',
    p1_file_image_analyze: 'image_analyze',
    p1_file_image_to_text: 'image_to_text',
  };
  // Extract action for consolidated file tool. Legacy executions used suffixed
  // tool ids, and some persisted records only have the action in metadata.
  const fileAction =
    (toTrimmedString(args.action) === 'read' ? 'view' : toTrimmedString(args.action)) ??
    legacyFileActionByToolId[normalizedToolId] ??
    legacyFileActionByToolId[rawNormalizedToolId] ??
    legacyFileActionByToolId[toolId] ??
    (toTrimmedString(previewMeta?.action) === 'read'
      ? 'view'
      : toTrimmedString(previewMeta?.action)) ??
    (toTrimmedString(resultEnvelopeMeta?.action) === 'read'
      ? 'view'
      : toTrimmedString(resultEnvelopeMeta?.action)) ??
    undefined;

  const renderBrowserExecuteJavascript = (title = 'Execute JavaScript') => {
    const frameSrc =
      previewFrame && typeof previewFrame.path === 'string'
        ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
        : extractScreenshotUrl(result, previewMeta);
    const isComputer = ['p1_computer_use', 'p1_codex_computer'].includes(normalizedToolId);
    // Use only this invocation's recorded app/stream identities, never names guessed from code.
    const nativeTargets = isComputer ? [execution, ...getNativeActionExecutions(execution)].map(item => {
      const metadata = item.metadata as Record<string, unknown> | undefined;
      const streamId = toTrimmedString(metadata?.streamId);
      const stream = streamId ? effectiveResolveStreamById(streamId) : null;
      return {
        name: toTrimmedString(stream?.appName) ?? toTrimmedString(metadata?.appName),
        icon: toTrimmedString(stream?.appIcon),
      };
    }).filter(target => target.name) : [];
    const appNames = [...new Set(nativeTargets.map(target => target.name))];
    const nativeAppName = appNames.length ? appNames.join(', ') :
      toTrimmedString(previewStream?.appName) ?? toTrimmedString(previewMeta?.appName) ??
      (toTrimmedString(args.app_id) ? getDefaultAppName(String(args.app_id)) : undefined);
    const appIcon = isComputer
      ? (appNames.length === 1 ? nativeTargets.find(target => target.icon)?.icon ?? undefined : undefined)
      : toTrimmedString(previewMeta?.appIcon) ?? undefined;
    const displayName = isComputer ? nativeAppName ?? 'Computer' :
      toTrimmedString(previewMeta?.displayName) ?? title;
    const actionLabel = isComputer ? 'Execute JavaScript' :
      toTrimmedString(previewMeta?.actionLabel) ?? undefined;
    const appIconFallback = isComputer ? <Monitor size={12} /> : undefined;
    const code =
      (typeof args.script === 'string' ? args.script : '') ||
      (typeof args.code === 'string' ? args.code : '');
    if (showResponse) {
      // Live responses carry structuredContent; persisted timelines can serialize
      // the same action envelope. Decode once before selecting business output.
      let response = result;
      if (typeof response === 'string') {
        try {
          response = JSON.parse(response);
        } catch {
          // Errors may be returned as plain text.
        }
      }
      const envelope =
        response && typeof response === 'object' ? (response as Record<string, unknown>) : null;
      const structured = (envelope?.structuredContent ?? envelope) as Record<
        string,
        unknown
      > | null;
      const output = (
        structured?.action ? structured.result : (previewMeta?.result ?? structured)
      ) as Record<string, unknown> | null;
      const outputValue =
        output?.stdout ??
        output?.result ??
        (structured?.action === 'query_dom' ? output : extractTextSummary(response));
      const errorValue = output?.stderr ?? output?.error ??
        (execution.isError ? outputValue : null);
      const stdout =
        outputValue == null
          ? null
          : typeof outputValue === 'string'
            ? outputValue
            : JSON.stringify(outputValue, null, 2);
      const stderr = errorValue == null ? null : String(errorValue);

      return (
        <BrowserJavaScriptResponsePreview
          code={code || undefined}
          stdout={execution.isError ? null : stdout}
          stderr={stderr}
          appIcon={appIcon}
          appIconFallback={appIconFallback}
          targetApp={isComputer ? nativeAppName ?? 'Computer' : undefined}
          screenshotUrl={code ? undefined : frameSrc}
          title={displayName}
          actionLabel={actionLabel}
          outputLanguage={title === 'Query DOM' ? 'text' : 'json'}
          forceReadableText={title === 'Query DOM'}
        />
      );
    }
    return (
      <BrowserJavaScriptPreview
        code={code}
        reason={toTrimmedString(args.x_aglit_ai_tool_reason) ?? undefined}
        appIcon={appIcon}
        appIconFallback={appIconFallback}
          targetApp={isComputer ? nativeAppName ?? 'Computer' : undefined}
        screenshotUrl={code ? undefined : frameSrc}
        title={displayName}
        actionLabel={actionLabel}
      />
    );
  };

  // Type-safe switch using TypedToolId - legacy names will fail type check
  const typedToolId = (
    legacyFileActionByToolId[normalizedToolId] || legacyFileActionByToolId[rawNormalizedToolId]
      ? 'p1_file'
      : toolId
  ) as TypedToolId;
  const goalToolName = normalizedToolId.replace(/^(?:functions[._]|mcp__[^_]+__)/u, '');
  if (['create_goal', 'get_goal', 'update_goal', 'p1_goal'].includes(goalToolName) || goalToolName.startsWith('p1_goal_')) {
    return showResponse && execution.isError ? fallbackResponse :
      <GoalPreview args={argsRecord} result={result} response={showResponse} />;
  }
  if (normalizedToolId === 'p1_pdf') {
    return showResponse && execution.isError ? fallbackResponse :
      <div className="space-y-2"><PdfResultPreview args={argsRecord} result={result} response={showResponse} />
        {showResponse && fallbackImage ? fallbackResponse : null}</div>;
  }
  if (typedToolId === 'p1_chat' && argsRecord.action === 'list_pending_requests') {
    return showResponse ? execution.isError ? fallbackResponse : <PendingRequestsPreview result={result} />
      : <p className="text-[10px] text-muted-foreground">Check the selected chats for pending approvals and questions.</p>;
  }
  if (typedToolId === 'p1_employee' && argsRecord.action === 'list_devices') {
    return showResponse ? execution.isError ? fallbackResponse : <DeviceDiscoveryPreview result={result} />
      : <p className="text-[10px] text-muted-foreground">Find registered devices and their available controls.</p>;
  }
  const projectAction = projectActionOf(normalizedToolId, argsRecord.action);
  if (projectAction) {
    return <ProjectActionPreview action={projectAction} args={argsRecord} result={result} response={showResponse} isError={execution.isError} />;
  }
  if (normalizedToolId === 'p1_pipeline') {
    return <PipelinePreview args={argsRecord} result={result} response={showResponse} isError={execution.isError} />;
  }
  if (execution.metadata?.source === 'open_automation' && argsRecord.action === 'native_action') {
    const recordedFrame = resolveToolPreviewFrame({
      normalizedToolId, args: argsRecord, metadata: previewMeta, streams: [],
    }).frame;
    const frameSrc = recordedFrame && typeof recordedFrame.path === 'string'
      ? resolveSessionAssetSrc([recordedFrame.path]) : extractScreenshotUrl(result, previewMeta);
    return <NativeActionPreview execution={execution} response={showResponse} frameSrc={frameSrc} />;
  }
  const standardVisualAction = argsRecord.action;
  const mobileTerminalOutput = execution.toolName === 'mini_computer.local_tool' && argsRecord.action === 'terminal_execute'
    ? extractTypedOutput<{ text?: string; output?: string }>(result) : null;
  const nativeTerminal = mobileTerminalOutput ? {
    command: argsRecord.command,
    output: mobileTerminalOutput.output ?? mobileTerminalOutput.text,
  } : componentPreviewMeta?.source === 'codex-lifecycle-hook' &&
    componentPreviewMeta?.terminal && typeof componentPreviewMeta.terminal === 'object'
      ? componentPreviewMeta.terminal as Record<string, unknown> : null;
  if (componentPreviewMeta?.source === 'codex-lifecycle-hook' &&
      componentPreviewMeta.nativeToolName === 'apply_patch' && typeof argsRecord.patch === 'string') {
    if (showResponse && execution.isError) return fallbackResponse;
    const patchPath = extractPatchFilePath(argsRecord.patch);
    return <FileUpdatePreview filePath={patchPath ?? 'Patch'} diff={argsRecord.patch}
      language={getLanguageFromPath(patchPath)} action="patch" />;
  }
  if (nativeTerminal) {
    return <TerminalActionTimelinePreview action={typeof nativeTerminal.command === 'string' ? 'type' : 'view'}
      command={toTrimmedString(nativeTerminal.command)}
      output={showResponse && typeof nativeTerminal.output === 'string' ? nativeTerminal.output : undefined}
      isResponse={showResponse} isError={execution.isError} terminalLabel="Terminal" />;
  }
  if (
    ['p1_computer_use', 'p1_codex_computer'].includes(typedToolId ?? '') &&
    (standardVisualAction === 'inspect_system_prompt' || standardVisualAction === 'respond_system_prompt')
  ) {
    return <SystemPromptPreview args={argsRecord} result={result} metadata={componentPreviewMeta}
      showResponse={showResponse} />;
  }
  // Executed JavaScript retains its audited input after completion.
  if (['p1_browser_use', 'p1_computer_use', 'p1_codex_computer'].includes(typedToolId) &&
      standardVisualAction === 'execute') {
    return renderBrowserExecuteJavascript();
  }
  if (['p1_browser_use', 'p1_computer_use', 'p1_codex_computer'].includes(typedToolId) &&
      standardVisualAction === 'capture') {
    if (!showResponse) return fallbackRequest;
    const captureOutput = extractTypedOutput<{
      imageAssetUri?: string;
      screenshotPath?: string;
    }>(result, previewMeta);
    const captureSrc = !execution.isError && resolveSessionAssetSrc([
      toTrimmedString(captureOutput?.imageAssetUri),
      toTrimmedString(previewMeta?.imageAssetUri),
      toTrimmedString(resultEnvelopeMeta?.imageAssetUri),
      toTrimmedString(captureOutput?.screenshotPath),
      toTrimmedString(previewMeta?.screenshotPath),
      toTrimmedString(resultEnvelopeMeta?.screenshotPath),
    ]);
    if (!captureSrc) {
      return renderFallbackSummary(
        fallbackTitle,
        execution.isError,
        execution.isError
          ? resolveToolResponsePreviewSummary(result, previewMeta?.result)
          : resolveToolResponseFallbackSummary(result, previewMeta?.result, execution.metadata?.isExecuting === true)
      );
    }
    return (
      <ExpandableSecureImage src={captureSrc} alt={fallbackTitle} dialogTitle={fallbackTitle}
        containerClassName="w-full"
        className={`h-auto w-full bg-neutral-100 object-contain ${timelinePreview ? TIMELINE_TOOL_PREVIEW_MAX_HEIGHT_CLASS : ''}`} />
    );
  }
  if (isStandardVisualAction(typedToolId, standardVisualAction, previewMeta)) {
    const structuredBrowserAction = typedToolId === 'p1_browser_use' &&
      ['click', 'move', 'drag', 'scroll', 'type'].includes(standardVisualAction);
    const browserActionProof = previewMeta?.browserActionPreview as {
      assetUri?: unknown; marker?: Record<string, unknown>;
    } | undefined;
    const browserActionSrc = structuredBrowserAction && showResponse && !hideStreamPreview &&
      typeof browserActionProof?.assetUri === 'string'
      ? resolveSessionAssetSrc([browserActionProof.assetUri]) : undefined;
    const standardFrameSrc =
      previewFrame && typeof previewFrame.path === 'string'
        ? resolveSessionAssetSrc([previewFrame.path])
        : extractScreenshotUrl(result, previewMeta);
    const standardOverlay =
      standardVisualAction === 'click' && previewFrame
        ? computeClickOverlay(argsRecord, previewFrame)
        : null;
    return (
      <div className="min-w-0 space-y-2">
        <StandardVisualActionPreview
        fallback={showApprovalFallback && !showResponse ? (
          <ApprovalRequestFallback args={argsRecord} reason={fallbackReason} previewUnavailable />
        ) : typedToolId === 'p1_browser_use' && standardVisualAction === 'execute'
          ? renderBrowserExecuteJavascript('Browser')
          : showResponse ? fallbackResponse : fallbackRequest}
        toolId={typedToolId}
        action={standardVisualAction}
        args={argsRecord}
        presentation={previewMeta}
        reason={fallbackReason ?? undefined}
        frameSrc={structuredBrowserAction ? undefined : standardFrameSrc}
        browserActionEvidence={browserActionSrc ? { src: browserActionSrc, marker: browserActionProof?.marker } : undefined}
        fallbackFrame={structuredBrowserAction ? null : previewFrame}
        overlay={standardOverlay}
        streamId={structuredBrowserAction ? null : previewStreamId}
        streamSessionId={previewStreamSessionId}
        streamLabel={previewStreamLabel}
        streamIcon={previewStreamIcon}
        resolveStreamById={effectiveResolveStreamById}
        resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? ''}
        />
      </div>
    );
  }
  if (isTaskMessage(execution)) {
    return <TaskMessagePreview args={args} result={result}
      _meta={componentPreviewMeta} isError={execution.isError} />;
  }
  if (typedToolId === 'p1_task' && argsRecord.action === 'list_employees') {
    if (showResponse && execution.isError) return fallbackResponse;
    return (
      <EmployeeRosterPreview
        result={result}
        metadata={componentPreviewMeta}
        response={showResponse}
      />
    );
  }
  if ((typedToolId === 'p1_task' || typedToolId === 'p1_employee') && isTaskAssignment(execution)) {
    return (
      <TaskAssignmentPreview
        args={args}
        result={result}
        _meta={componentPreviewMeta}
        isError={execution.isError}
        response={showResponse}
      />
    );
  }
  if (typedToolId === 'p1_task' && argsRecord.action === 'pause_until') {
    return (
      <PauseUntilTaskPreview
        args={args}
        result={result}
        isError={execution.isError}
        _meta={componentPreviewMeta}
        response={showResponse}
        employeeId={executionEmployeeId}
        sessionId={executionSessionId}
        deviceId={
          typeof execution.metadata?.deviceId === 'string'
            ? execution.metadata.deviceId
            : undefined
        }
      />
    );
  }
  const mappedAction = typedToolId === 'p1_file' ? fileAction
    : typedToolId === 'p1_todo' ? resolveTodoAction(args, rawNormalizedToolId)
    : toTrimmedString(argsRecord.action);
  const actionPresentations = ACTION_PRESENTATIONS[typedToolId] as
    Readonly<Record<string, ActionPresentation | undefined>> | undefined;
  const mappedPresentation = mappedAction && actionPresentations &&
    Object.prototype.hasOwnProperty.call(actionPresentations, mappedAction)
    ? actionPresentations[mappedAction] : undefined;
  if (mappedPresentation) {
    if (typedToolId === 'p1_file' && !filePath && !['search', 'search_paths', 'search_content'].includes(mappedAction ?? '')) {
      return showResponse ? fallbackResponse : fallbackRequest;
    }
    const Component = showResponse ? mappedPresentation.response : mappedPresentation.request;
    return <Component args={args} result={result} isError={execution.isError}
      _meta={typedToolId === 'p1_todo' && mappedAction === 'view'
        ? { ...componentPreviewMeta, isExecuting: execution.metadata?.isExecuting }
        : componentPreviewMeta}
      proofPreview={todoProofExecution ? (
        <FormattedToolRequestAndResponse execution={todoProofExecution} sessionId={executionSessionId} showResponse />
      ) : undefined} />;
  }
  // Persisted histories can contain retired tool identifiers.
  switch (typedToolId as TypedToolId | 'p1_custom' | 'p1_photos' | 'p1_iphone') {
    // Consolidated File Tool (p1_file with action parameter)
    case 'p1_file':
      if (
        !filePath &&
        fileAction !== 'search' &&
        fileAction !== 'search_paths' &&
        fileAction !== 'search_content' &&
        fileAction !== 'patch'
      ) {
        return showResponse ? fallbackResponse : fallbackRequest;
      }
      switch (fileAction) {
        case 'write':
        case 'session_write':
          return (
            <FileWritePreview filePath={filePath!} content={content || ''} language={language} />
          );
        case 'update':
        case 'patch':
        case 'revert':
          if (showResponse && execution.isError) return fallbackResponse;
          return (
            <FileUpdatePreview
              filePath={filePath || 'Patch'}
              diff={diff}
              content={content || (typeof args.patch === 'string' ? args.patch : undefined)}
              language={language}
              action={fileAction}
              oldString={typeof args.old_string === 'string' ? args.old_string : undefined}
              newString={typeof args.new_string === 'string' ? args.new_string : undefined}
              showResponse={showResponse}
              isError={execution.isError}
            />
          );
        case 'delete':
          return <FileDeletePreview filePath={filePath!} />;
        case 'view':
          if (!showResponse) {
            return (
              <FileViewRequest
                args={args}
                result={result}
                _meta={componentPreviewMeta}
                employeeId={executionEmployeeId}
                sessionId={executionSessionId}
                awaitingApproval={showApprovalFallback}
              />
            );
          }
          return (
            <FileViewResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
              sessionId={executionSessionId}
            />
          );
        default:
          return showResponse ? fallbackResponse : fallbackRequest;
      }

    // Terminal Tools - unified session tool
    case 'p1_terminal': {
      const resultRecord =
        result && typeof result === 'object' ? (result as Record<string, unknown>) : undefined;
      const meta = resultRecord?._meta as Record<string, unknown> | undefined;
      const action = (
        (typeof args.action === 'string' && args.action) ||
        (previewMeta?.action as string | undefined) ||
        (meta?.action as string | undefined) ||
        'view'
      ).toLowerCase();
      const terminalMeta =
        componentPreviewMeta?.terminal && typeof componentPreviewMeta.terminal === 'object'
          ? (componentPreviewMeta.terminal as Record<string, unknown>)
          : undefined;
      const resultTerminalMeta =
        meta?.terminal && typeof meta.terminal === 'object'
          ? (meta.terminal as Record<string, unknown>)
          : undefined;
      const terminalWindowId =
        toTrimmedString(args.windowId) ??
        toTrimmedString(args.window_id) ??
        toTrimmedString(resultRecord?.windowId) ??
        toTrimmedString(resultRecord?.terminalSessionId) ??
        toTrimmedString(componentPreviewMeta?.windowId) ??
        toTrimmedString(componentPreviewMeta?.terminalSessionId) ??
        toTrimmedString(terminalMeta?.windowId) ??
        toTrimmedString(terminalMeta?.terminalSessionId) ??
        toTrimmedString(meta?.windowId) ??
        toTrimmedString(meta?.terminalSessionId) ??
        toTrimmedString(resultTerminalMeta?.windowId) ??
        toTrimmedString(resultTerminalMeta?.terminalSessionId) ??
        previewStreamId ??
        soleTerminalPreviewStreamId;
      const typedTerminalOutput = extractTypedOutput<{
        output?: string;
        processStatus?: string;
        outputUnchanged?: boolean;
      }>(result, componentPreviewMeta);
      // Opening with a command stores its audited output separately from the session result.
      // Transport Markdown must never become the user-facing terminal preview body.
      let terminalEnvelope = resultRecord;
      if (!terminalEnvelope && typeof result === 'string') {
        try {
          const parsed = JSON.parse(result);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) terminalEnvelope = parsed;
        } catch { /* Plain transport text is not structured terminal output. */ }
      }
      const envelopeMeta = terminalEnvelope?._meta as Record<string, unknown> | undefined;
      const commandResult = [envelopeMeta?.commandResult, componentPreviewMeta?.commandResult,
        terminalEnvelope?.commandResult].find(value => value && typeof value === 'object') as
        Record<string, unknown> | undefined;
      const terminalOutput = toTrimmedString(typedTerminalOutput?.output) ??
        toTrimmedString(commandResult?.output) ??
        (!execution.isError ? readTerminalCloseResult(action, result, componentPreviewMeta) : null);
      const executedCommand =
        toTrimmedString(args.command) ??
        (action === 'type' ? toTrimmedString(args.text) : null) ??
        (action === 'change_directory' ? toTrimmedString(args.path) : null);
      const idCandidates = [
        resultRecord?.terminalIds,
        componentPreviewMeta?.terminalIds,
        meta?.terminalIds,
      ];
      const terminalIds =
        idCandidates
          .find(Array.isArray)
          ?.filter(
            (value): value is string => typeof value === 'string' && value.trim().length > 0
          ) ?? [];
      const terminalStreams = effectiveLiveStreams.filter(isTerminalStream);
      const listedTerminalIds =
        terminalIds.length > 0
          ? terminalIds
          : terminalStreams
              .map(stream => stream.streamId)
              .filter((value): value is string => Boolean(value));
      const terminalSessions = listedTerminalIds.map(id => {
        const stream = terminalStreams.find(candidate => candidate.streamId === id);
        return {
          id,
          name: stream
            ? deriveStreamTitle(stream.appName, stream.windowName, stream.tabName)
            : 'Terminal',
        };
      });
      const terminalLabel =
        terminalSessions.find(session => session.id === terminalWindowId)?.name ??
        previewStreamLabel;
      const renderTerminalSessionList = () => (
        <TerminalSessionListPreview sessions={terminalSessions} />
      );

      if (action === 'list' && showResponse) return renderTerminalSessionList();
      if (action === 'snapshot' && showResponse && fallbackImage) {
        const terminalStream = terminalStreams.find(stream => stream.streamId === terminalWindowId);
        return (
          <ExpandableSecureImage
            src={fallbackImage}
            alt={terminalLabel || 'Terminal snapshot'}
            dialogTitle={terminalLabel || 'Terminal snapshot'}
            thumbnailMode="terminal"
            containerClassName="w-full"
            onActivate={terminalStream ? async () => {
              const focused = await focusLiveStreamPreviewTarget({
                stream: terminalStream,
                employeeId: executionEmployeeId,
                sessionId: executionSessionId,
                deviceId: typeof execution.metadata?.deviceId === 'string'
                  ? execution.metadata.deviceId : undefined,
              });
              if (!focused) throw new Error('The original terminal stream is unavailable.');
            } : undefined}
          />
        );
      }
      return (
        <TerminalActionTimelinePreview
          action={action}
          command={executedCommand}
          output={terminalOutput}
          outputUnchanged={typedTerminalOutput?.outputUnchanged === true}
          status={typedTerminalOutput?.processStatus}
          terminalLabel={terminalLabel}
          sessions={terminalSessions}
          isError={execution.isError}
          isResponse={showResponse}
        />
      );
    }

    // Physical mobile device tools share one structured renderer per platform.
    case 'p1_iphone':
    case 'p1_android': {
      const platform = toolId === 'p1_iphone' ? 'ios' : 'android';
      if (showResponse) {
        return (
          <MobileDeviceResponse
            platform={platform}
            args={args}
            result={result}
            isError={execution.isError}
            _meta={componentPreviewMeta}
          />
        );
      }
      return <MobileDeviceRequest platform={platform} args={args} />;
    }
    case 'p1_system': {
      const systemAction = (args as { action?: string }).action;
      switch (systemAction) {
        case 'view_action_input_schema':
          return showResponse
            ? execution.isError ? fallbackResponse : <ToolSchemaPreview result={result} />
            : <p className="break-words text-[10px] leading-[14px]">Read supported inputs for <span className="font-mono">{String(argsRecord.tool_name ?? 'the selected tool')} · {String(argsRecord.tool_action ?? 'the selected action')}</span>.</p>;
        case 'execute_tools':
          if (showResponse) {
            if (executeToolsChildExecutions.length > 0) {
              return (
                <div className="max-h-[min(28rem,60vh)] space-y-2 overflow-y-auto pr-1">
                  {executeToolsChildExecutions.map((child, index) => {
                    const childKey =
                      typeof child.id === 'string' && child.id.trim().length > 0
                        ? child.id
                        : typeof child.toolUseId === 'string' && child.toolUseId.trim().length > 0
                          ? child.toolUseId
                          : `${String(child.toolName || 'execute-tools-child')}-${index}`;
                    return (
                      <FormattedToolRequestAndResponse
                        key={childKey}
                        execution={child}
                        showResponse={true}
                        sessionId={sessionId}
                        preferImageOnly={preferImageOnly}
                        hideStreamPreview={hideStreamPreview}
                      />
                    );
                  })}
                </div>
              );
            }
            return (
              <ExecuteToolsResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <ExecuteToolsRequest args={args} _meta={componentPreviewMeta} />;
        case 'computer_metrics':
          if (showResponse) {
            return (
              <ComputerMetricsResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return fallbackRequest;
        case 'stop_session': {
          const stopResult = extractTypedOutput<{ success?: boolean }>(
            result,
            componentPreviewMeta
          );
          return (
            <StandardToolPreview
              fallbackTitle="Stop Session"
              summary={
                showResponse
                  ? stopResult?.success === false || execution.isError
                    ? 'Unable to stop session.'
                    : 'Session stopped.'
                  : 'Stopping session.'
              }
              isError={showResponse && (stopResult?.success === false || execution.isError)}
            />
          );
        }
        default:
          return showResponse ? fallbackResponse : fallbackRequest;
      }
    }

    // System - Chat (unified: send_message, send_messages, view, publish, unpublish)
    case 'p1_chat': {
      const chatAction = (args as { action?: string }).action;
      if (chatAction === 'send_message' && !showResponse) {
        const { action: _action, message, ...details } = argsRecord;
        if (typeof message !== 'string' || !message.trim()) return fallbackRequest;
        const rows = buildSafeApprovalRequestRows(details).slice(0, 10);

        return (
          <div className="min-w-0 space-y-2 text-[10px] leading-[14px]">
            <div className="rounded-md border border-border/70 bg-muted/20 px-2.5 py-2">
              <p className="mb-1 font-medium text-muted-foreground">Message</p>
              <p className="max-h-36 overflow-y-auto whitespace-pre-wrap break-words text-foreground" dir="auto">{message}</p>
            </div>
            {rows.length > 0 && (
              <details className="min-w-0">
                <summary className="cursor-pointer rounded px-1 py-1.5 font-medium text-muted-foreground hover:text-foreground">
                  Delivery details
                </summary>
                <dl className="space-y-1 px-1 pb-1">
                  {rows.map(({ label, value }, index) => (
                    <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2">
                      <dt className="break-words text-muted-foreground">{label}</dt>
                      <dd className="break-words text-right text-foreground">{value}</dd>
                    </div>
                  ))}
                </dl>
              </details>
            )}
          </div>
        );
      }
      if (['get', 'list', 'search', 'view'].includes(chatAction ?? '')) {
        if (showResponse) {
          return (
            <ChatResultPreview
              result={result}
              isError={execution.isError}
              metadata={componentPreviewMeta}
            />
          );
        }
        return chatAction === 'view' ? <ViewSessionRequest args={args} /> : fallbackRequest;
      }
      // Keep the timeline card non-empty for actions without a specialized renderer.
      return showResponse ? fallbackResponse : fallbackRequest;
    }

    case 'p1_employee': {
      const employeeAction = (args as { action?: string }).action;
      if (employeeAction === 'list' || employeeAction === 'list_employees') {
        if (showResponse && execution.isError) return fallbackResponse;
        return (
          <EmployeeRosterPreview
            result={result}
            metadata={componentPreviewMeta}
            response={showResponse}
          />
        );
      }
      if (employeeAction === 'pause_until') {
        return (
          <PauseUntilTaskPreview
            args={args}
            result={result}
            isError={execution.isError}
            _meta={componentPreviewMeta}
            response={showResponse}
            employeeId={executionEmployeeId}
            sessionId={executionSessionId}
            deviceId={
              typeof execution.metadata?.deviceId === 'string'
                ? execution.metadata.deviceId
                : undefined
            }
          />
        );
      }
      return (
        <EmployeeActionPreview
          args={argsRecord}
          result={result}
          metadata={componentPreviewMeta}
          isError={execution.isError}
          response={showResponse}
        />
      );
    }

    case 'p1_photos':
      return showResponse ? (
        <PhotosResponse
          args={args}
          result={result}
          isError={execution.isError}
          _meta={componentPreviewMeta}
        />
      ) : (
        <PhotosRequest args={args} result={result} _meta={componentPreviewMeta} />
      );

    // Custom tool (describe, invoke, get_schema)
    case 'p1_custom': {
      if (showResponse) {
        return (
          <CustomToolResponse
            args={args}
            result={result}
            isError={execution.isError}
            preferImageOnly={preferImageOnly}
            _meta={componentPreviewMeta}
          />
        );
      }
      return <CustomToolRequest args={args} _meta={componentPreviewMeta} />;
    }

    // Camera tool (remote and desktop camera capture)
    case 'p1_camera': {
      if (showResponse) {
        return (
          <CameraResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={componentPreviewMeta}
          />
        );
      }
      // No custom request preview - use fallback
      return fallbackRequest;
    }

    default:
      return showResponse ? fallbackResponse : fallbackRequest;
  }
}

const FormattedToolRequestAndResponseContent = memo(FormattedToolRequestAndResponseComponent);

export const FormattedToolRequestAndResponse = memo(
  (inputProps: FormattedToolRequestAndResponseProps) => {
    const isTimelinePreview = useIsTimelineToolPreview();
    const previewSessionId =
      inputProps.sessionId ??
      (typeof inputProps.execution.metadata?.sessionId === 'string'
        ? inputProps.execution.metadata.sessionId
        : undefined);
    const auditedExecution = useMemo(
      () => resolveToolDetailExecution(inputProps.execution) ?? inputProps.execution,
      [inputProps.execution]
    );
    const { previewRef, execution } = useVisibleFilePreviewExecution(
      auditedExecution,
      previewSessionId,
      true
    );
    const viewedExecution = useMemo(
      () => inputProps.showResponse === false ? null : resolveViewedToolPreviewExecution(execution),
      [execution, inputProps.showResponse]
    );
    const requestProps = { ...inputProps, execution };
    const props = viewedExecution
      ? {
          ...requestProps,
          execution: viewedExecution,
          sessionId: viewedExecution.metadata?.sessionId ?? previewSessionId,
        }
      : requestProps;
    const resolvePresentation = useToolPresentationStore(state => state.resolvePresentation);
    const presentation = useMemo(
      () => resolvePresentation({ execution: props.execution }),
      [props.execution, resolvePresentation]
    );
    const showRequest = props.showRequest === true;
    const showResponse = props.showResponse !== false;
    const hasResponseData = props.execution.result != null || props.execution.isError === true;
    const previewContent =
      // A timeline card advances from request to response; it never stacks both.
      showRequest && showResponse ? (
        <TimelinePreview
          request={<FormattedToolRequestAndResponseContent {...requestProps} showResponse={false} />}
          response={
            hasResponseData ? (
              <FormattedToolRequestAndResponseContent {...props} showResponse={true} />
            ) : null
          }
        />
      ) : (
        <FormattedToolRequestAndResponseContent {...props} />
      );

    return (
      <ToolPreviewPresentationProvider presentation={presentation}>
        <div
          ref={previewRef}
          className={`min-w-0 text-[10px] leading-[14px] ${isTimelinePreview ? 'flex h-full min-h-0 w-full flex-col' : 'min-h-0 w-full'}`}
          data-tool-execution-preview
        >
          {props.showHeader !== false && (
            <div className="shrink-0 pb-1">
              <ToolPreviewHeader title={presentation.displayName} hideReason />
            </div>
          )}
          <ToolPreviewBodyProvider value={true}>
            <div
              className={isTimelinePreview ? 'min-h-0 flex-1 overflow-hidden' : 'min-h-0'}
              data-tool-preview-body
            >
              {previewContent}
            </div>
          </ToolPreviewBodyProvider>
        </div>
      </ToolPreviewPresentationProvider>
    );
  }
);
FormattedToolRequestAndResponse.displayName = 'FormattedToolRequestAndResponse';
