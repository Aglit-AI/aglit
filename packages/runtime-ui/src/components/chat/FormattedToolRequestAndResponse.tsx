import { useSessionConversationStore } from '../../stores/sessionConversationStore';
import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';

import { memo, useEffect, useMemo, useState } from 'react';

import {
  LiveStream,
  P1TodoInput,
  ToolExecutionRecord,
  ToolId,
  TypedToolId,
  VisualFrame,
  deriveStreamTitle,
} from '@aglit-ai/types';

import { isTerminalStream, useLiveStreamStore } from '../../stores/liveStreamStore';
import { useToolPresentationStore } from '../../stores/toolPresentationStore';
import { ApprovalRequestFallback } from './ApprovalRequestFallback';
import { resolveDesktopPlatformIconDataUri } from './shared/DesktopPlatformIcon';
import { isToolExecutionHiddenFromPill } from './shared/ToolExecutionPill';
import { ToolIcon } from './shared/ToolIcon';
import { FileTextContent } from './shared/FileTextPreview';
import {
  ToolPreviewPresentationProvider,
  useToolPreviewPresentation,
} from './shared/ToolPreviewPresentation';
import { buildExecuteToolsChildren } from './shared/executeToolsModel';
import { resolveTodoAction } from './shared/todoActions';
import { resolveToolDetailExecution } from './shared/toolDetailExecution';
import { resolveViewedToolPreviewExecution } from './shared/viewedToolPreviewExecution';
import {
  AppOpenRequestPreview,
  AppOpenResponsePreview,
  BrowserCheckDownloadProgressPreview,
  BrowserDownloadPreview,
  BrowserJavaScriptPreview,
  BrowserJavaScriptResponsePreview,
  FileDeletePreview,
  FileUpdatePreview,
  FileWritePreview,
  TerminalActionTimelinePreview,
  TerminalSessionListPreview,
  getLanguageFromPath,
} from './tool-previews';
import { BrowserActionPreview } from './tool-previews/BrowserActionPreview';
import { extractPatchFilePath } from './live-stream/SplitDiffPreview';
import { ChatResultPreview } from './tool-previews/ChatResultPreview';
import { EmployeeActionPreview } from './tool-previews/EmployeeActionPreview';
import { EmployeeRosterPreview } from './tool-previews/EmployeeRosterPreview';
import { StandardToolPreview } from './tool-previews/StandardToolPreview';
import { PipelinePreview } from './tool-previews/PipelinePreview';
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
import { normalizeToolIdentifier } from './toolIdentifiers';
// New tool components - organized by provider and request/response
import {
  // System (todos + wait)
  AddTodosRequest,
  AddTodosResponse,
  BrowserCloseTabRequest,
  BrowserCloseTabResponse,
  BrowserListBrowsersRequest,
  BrowserListBrowsersResponse,
  BrowserListTabsRequest,
  BrowserListTabsResponse,
  BrowserListWindowsRequest,
  BrowserListWindowsResponse,
  // Browser
  BrowserNavigateRequest,
  BrowserNavigateResponse,
  BrowserNavigateWithNetworkLogsRequest,
  BrowserNavigateWithNetworkLogsResponse,
  BrowserOpenTabRequest,
  BrowserOpenTabResponse,
  BrowserSelectFileRequest,
  BrowserSelectFileResponse,
  BrowserSwitchTabRequest,
  BrowserSwitchTabResponse,
  BrowserViewLogsRequest,
  BrowserViewLogsResponse,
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
  DesktopFocusWindowResponse,
  DesktopWindowRequest,
  DesktopWindowResponse,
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
  // These legacy request renderers contain only a heading. The dialog owns
  // that heading, so show the saved target arguments through its safe fallback.
  if (executionToolId === 'p1_desktop' &&
      ['', 'view', 'screenshot', 'close', 'list_apps', 'get_displays'].includes(
        String(execution.arguments?.action ?? '')
      )) {
    return false;
  }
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
  ) as ToolId;
  const rawArgs = execution.arguments || {};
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
  const rawNormalizedToolId = useMemo(() => {
    const resolved = (execution.metadata as Record<string, unknown> | undefined)?.resolvedToolId;
    const rawId =
      typeof resolved === 'string' && resolved.trim().length > 0 ? resolved : execution.toolName;
    return normalizeToolIdentifier(rawId);
  }, [execution.metadata, execution.toolName]);
  const normalizedToolId = useMemo(() => {
    const resolved = (execution.metadata as Record<string, unknown> | undefined)?.resolvedToolId;
    const rawId =
      typeof resolved === 'string' && resolved.trim().length > 0 ? resolved : execution.toolName;
    const normalized = normalizeToolIdentifier(rawId);
    if (normalized === 'p1_todo' || normalized.startsWith('p1_todo_')) {
      return 'p1_todo';
    }
    return normalized;
  }, [execution.metadata, execution.toolName]);
  const previewMeta = useMemo(() => resolveToolPreviewMetadata(execution), [execution]);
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
  const fallbackRequest =
    showApprovalFallback ? (
      <ApprovalRequestFallback
        args={argsRecord}
        reason={fallbackReason}
      />
    ) : (
      renderFallbackSummary(fallbackTitle, execution.isError, 'Waiting to run')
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
    const appIcon = toTrimmedString(previewMeta?.appIcon) ?? undefined;
    const displayName = toTrimmedString(previewMeta?.displayName) ?? title;
    const actionLabel = toTrimmedString(previewMeta?.actionLabel) ?? undefined;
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
          stdout={execution.isError ? null : stdout}
          stderr={stderr}
          appIcon={appIcon}
          screenshotUrl={frameSrc}
          title={displayName}
          actionLabel={actionLabel}
          outputLanguage={title === 'Query DOM' ? 'text' : 'json'}
          forceReadableText={title === 'Query DOM'}
        />
      );
    }
    return (
      <BrowserJavaScriptPreview
        code={
          (typeof args.script === 'string' ? args.script : '') ||
          (typeof args.code === 'string' ? args.code : '')
        }
        reason={toTrimmedString(args.x_aglit_ai_tool_reason) ?? undefined}
        appIcon={appIcon}
        screenshotUrl={frameSrc}
        title={displayName}
        actionLabel={actionLabel}
      />
    );
  };

  const renderBrowserDownloadPreview = () => {
    const meta = (
      result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
    ) as Record<string, unknown> | undefined;
    const isError =
      (result && typeof result === 'object' && (result as Record<string, unknown>).isError) ===
      true;
    const errorText =
      result && typeof result === 'object'
        ? ((result as Record<string, unknown>).content as Array<{ type: string; text: string }>)
            ?.find(c => c.type === 'text')
            ?.text?.replace(/^❌\s*/, '')
        : undefined;
    const downloadIcon =
      toTrimmedString(previewMeta?.appIcon) ??
      toTrimmedString(execution.presentation?.appIcon) ??
      null;
    return (
      <BrowserDownloadPreview
        url={toTrimmedString(args.url) ?? ''}
        title={
          toTrimmedString(previewMeta?.actionLabel) ??
          toTrimmedString(execution.presentation?.actionLabel) ??
          undefined
        }
        icon={downloadIcon ? <ToolIcon src={downloadIcon} /> : null}
        fileName={
          (meta?.fileName as string | undefined) || toTrimmedString(args.file_name) || undefined
        }
        reason={toTrimmedString(args.x_aglit_ai_tool_reason) ?? undefined}
        screenshotUrl={
          previewFrame && typeof previewFrame.path === 'string'
            ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
            : undefined
        }
        streamId={meta?.streamId as string | undefined}
        filePath={meta?.filePath as string | undefined}
        isError={isError}
        errorMessage={isError ? errorText : undefined}
      />
    );
  };

  const renderBrowserCheckDownloadProgressPreview = () => {
    const meta = (
      result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
    ) as Record<string, unknown> | undefined;
    const isError =
      (result && typeof result === 'object' && (result as Record<string, unknown>).isError) ===
      true;
    const errorText =
      isError && result && typeof result === 'object'
        ? ((result as Record<string, unknown>).content as Array<{ type: string; text: string }>)
            ?.find(c => c.type === 'text')
            ?.text?.replace(/^❌\s*/, '')
        : undefined;
    return (
      <BrowserCheckDownloadProgressPreview
        streamId={toTrimmedString(args.streamId) || (meta?.streamId as string) || ''}
        status={meta?.status as 'running' | 'completed' | 'error' | undefined}
        progress={meta?.progress as number | undefined}
        fileName={meta?.fileName as string | undefined}
        filePath={meta?.filePath as string | undefined}
        errorMessage={errorText}
      />
    );
  };

  // Type-safe switch using TypedToolId - legacy names will fail type check
  const typedToolId = (
    legacyFileActionByToolId[normalizedToolId] || legacyFileActionByToolId[rawNormalizedToolId]
      ? 'p1_file'
      : toolId
  ) as TypedToolId;
  if (normalizedToolId === 'p1_pipeline') {
    return <PipelinePreview args={argsRecord} result={result} response={showResponse} isError={execution.isError} />;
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
    const browserCode = typedToolId === 'p1_browser_use' && standardVisualAction === 'execute' &&
      typeof argsRecord.code === 'string' && argsRecord.code.trim()
        ? argsRecord.code
        : null;
    return (
      <div className="min-w-0 space-y-2">
        <StandardVisualActionPreview
        fallback={browserCode && !showResponse ? (
          <FileTextContent content={browserCode} language="javascript"
            heightClassName="max-h-36 [&_[data-code-preview]]:max-h-36" />
        ) : showApprovalFallback && !showResponse ? (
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
  // Persisted histories can contain retired tool identifiers.
  switch (typedToolId as TypedToolId | 'p1_custom' | 'p1_photos') {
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
          return (
            <FileUpdatePreview
              filePath={filePath || 'Patch'}
              diff={diff}
              content={content || (typeof args.patch === 'string' ? args.patch : undefined)}
              language={language}
              action={fileAction}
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
        case 'image_analyze':
          if (showResponse) {
            return (
              <FileImageAnalyzeResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <FileImageAnalyzeRequest args={args} />;
        case 'image_to_text':
          if (showResponse) {
            return (
              <FileImageToTextResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <FileImageToTextRequest args={args} />;
        case 'search':
        case 'search_paths':
        case 'search_content':
          if (showResponse) {
            return (
              <FileSearchResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <FileSearchRequest args={args} />;
        case 'open':
          if (showResponse) {
            return (
              <FileOpenResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <FileOpenRequest args={args} />;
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
        toTrimmedString(commandResult?.output);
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

    // Browser Tools - unified p1_browser with action discriminator
    case 'p1_browser': {
      const browserAction = typeof args.action === 'string' ? args.action : undefined;
      switch (browserAction) {
        case 'list':
          if (showResponse) {
            return (
              <BrowserListBrowsersResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <BrowserListBrowsersRequest args={args} />;
        case 'navigate':
          // Check for network logs or debugger mode
          if (args.networkLogs) {
            if (showResponse) {
              return (
                <BrowserNavigateWithNetworkLogsResponse
                  args={args}
                  result={result}
                  isError={execution.isError}
                  _meta={componentPreviewMeta}
                />
              );
            }
            return <BrowserNavigateWithNetworkLogsRequest args={args} />;
          }
          if (showResponse) {
            return (
              <BrowserNavigateResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <BrowserNavigateRequest args={args} />;
        case 'execute_javascript':
          return renderBrowserExecuteJavascript();
        case 'query_dom':
          return renderBrowserExecuteJavascript('Query DOM');
        case 'list_windows':
          if (showResponse) {
            return (
              <BrowserListWindowsResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <BrowserListWindowsRequest args={args} />;
        case 'list_tabs':
          if (showResponse) {
            return (
              <BrowserListTabsResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <BrowserListTabsRequest args={args} />;
        case 'open_tab':
          if (showResponse) {
            return (
              <BrowserOpenTabResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <BrowserOpenTabRequest args={args} />;
        case 'close_tab':
          if (showResponse) {
            return (
              <BrowserCloseTabResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <BrowserCloseTabRequest args={args} />;
        case 'switch_tab':
          if (showResponse) {
            return (
              <BrowserSwitchTabResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <BrowserSwitchTabRequest args={args} />;
        case 'view_logs':
          if (showResponse) {
            return (
              <BrowserViewLogsResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <BrowserViewLogsRequest args={args} />;
        case 'select_file':
          if (showResponse) {
            return (
              <BrowserSelectFileResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return (
            <BrowserSelectFileRequest
              args={args}
              screenshotUrl={
                previewFrame && typeof previewFrame.path === 'string'
                  ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
                  : extractScreenshotUrl(result, previewMeta)
              }
            />
          );
        case 'download_file':
          return renderBrowserDownloadPreview();
        case 'check_download_progress':
          return renderBrowserCheckDownloadProgressPreview();
        default: {
          const frameSrc =
            previewFrame && typeof previewFrame.path === 'string'
              ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
              : extractScreenshotUrl(result, previewMeta);
          return (
            <BrowserActionPreview
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
              showResponse={showResponse}
              screenshotUrl={frameSrc ?? undefined}
            />
          );
        }
      }
    }

    // Desktop Tools - unified p1_desktop with action discriminator
    case 'p1_desktop': {
      const desktopAction = args.action as string | undefined;
      const reason = args.x_aglit_ai_tool_reason as string | undefined;
      const argumentAppId =
        (args.appId as string | undefined) ||
        (args.bundleId as string | undefined) ||
        ((args as Record<string, unknown>).app_id as string | undefined);
      const argumentAppName = args.appName as string | undefined;
      const desktopDisplayName = toTrimmedString(previewMeta?.displayName) ?? undefined;
      const desktopActionLabel = toTrimmedString(previewMeta?.actionLabel) ?? undefined;
      const desktopAppIcon =
        toTrimmedString(previewMeta?.appIcon) ?? previewStreamIcon ?? undefined;

      switch (desktopAction) {
        case 'open': {
          const waitForLaunchArg =
            typeof args.waitForLaunch === 'boolean'
              ? args.waitForLaunch
              : typeof (args as Record<string, unknown>).wait_for_launch === 'boolean'
                ? ((args as Record<string, unknown>).wait_for_launch as boolean)
                : undefined;
          const activateAppArg =
            typeof args.activateApp === 'boolean'
              ? args.activateApp
              : typeof (args as Record<string, unknown>).activate_app === 'boolean'
                ? ((args as Record<string, unknown>).activate_app as boolean)
                : undefined;

          if (!showResponse) {
            return (
              <AppOpenRequestPreview
                appId={argumentAppId}
                appName={argumentAppName}
                appIcon={desktopAppIcon}
                displayName={desktopDisplayName}
                actionLabel={desktopActionLabel}
                reason={reason}
                waitForLaunch={waitForLaunchArg ?? true}
                activateApp={activateAppArg ?? false}
              />
            );
          }

          const resultRecord =
            result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
          const meta =
            (resultRecord?._meta as Record<string, unknown> | undefined) ??
            (execution.metadata as Record<string, unknown> | undefined);
          const frameSrc =
            previewFrame && typeof previewFrame.path === 'string'
              ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
              : undefined;
          const screenshotUrl = frameSrc ?? extractScreenshotUrl(result, previewMeta);
          const summary = extractTextSummary(result);
          const launchConfirmed = meta?.launchConfirmed as boolean | undefined;
          const frontmost = meta?.frontmost as boolean | null | undefined;
          const resolvedAppId =
            (meta?.appId as string | undefined) ||
            (meta?.desktopAppleBundleId as string | undefined) ||
            argumentAppId;
          const resolvedAppName = (meta?.appName as string | undefined) || argumentAppName;
          const success =
            (meta?.success as boolean | undefined) ??
            (execution?.isError ? false : undefined) ??
            true;
          const liveStreamEnabled = Boolean(
            meta?.desktopAppleBundleId || meta?.appId || argumentAppId
          );
          const message =
            typeof meta?.message === 'string'
              ? meta.message
              : typeof resultRecord?.message === 'string'
                ? (resultRecord.message as string)
                : undefined;
          return (
            <AppOpenResponsePreview
              appId={resolvedAppId}
              appName={resolvedAppName}
              appIcon={desktopAppIcon}
              displayName={desktopDisplayName}
              actionLabel={desktopActionLabel}
              activateApp={activateAppArg ?? false}
              liveStreamEnabled={liveStreamEnabled}
              launchConfirmed={launchConfirmed}
              frontmost={frontmost}
              success={success}
              summary={summary}
              message={message}
              screenshotUrl={screenshotUrl}
              streamFrameSrc={frameSrc ?? screenshotUrl}
              streamIcon={previewStreamIcon}
            />
          );
        }

        case 'focus':
          if (showResponse) {
            return (
              <DesktopFocusWindowResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <DesktopWindowRequest args={args} />;

        // Fallback for list, close, update_bounds, get_menu, select_menu, etc.
        default:
          if (showResponse) {
            return (
              <DesktopWindowResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <DesktopWindowRequest args={args} />;
      }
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
    // Todo Tools (unified) - route by action
    case 'p1_todo': {
      const todoAction = resolveTodoAction(args as P1TodoInput, rawNormalizedToolId);
      if (!todoAction) {
        return showResponse ? fallbackResponse : fallbackRequest;
      }
      switch (todoAction) {
        case 'add':
          if (showResponse) {
            return (
              <AddTodosResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <AddTodosRequest args={args} />;
        case 'view':
          if (showResponse) {
            return (
              <ViewTodosResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={{ ...componentPreviewMeta, isExecuting: execution.metadata?.isExecuting }}
              />
            );
          }
          return <ViewTodosRequest args={args} />;
        case 'mark_done':
          if (showResponse) {
            return (
              <MarkTodoDoneResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
                proofPreview={todoProofExecution ? (
                  <FormattedToolRequestAndResponse execution={todoProofExecution} sessionId={executionSessionId} showResponse={true} />
                ) : undefined}
              />
            );
          }
          return <MarkTodoDoneRequest args={args} />;
        default:
          return showResponse ? fallbackResponse : fallbackRequest;
      }
    }

    // System Core (unified: wait, speak, update, respond_to_user, etc.)
    case 'p1_system': {
      const systemAction = (args as { action?: string }).action;
      switch (systemAction) {
        case 'speak':
          if (showResponse) {
            return (
              <SpeakResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <SpeakRequest args={args} />;
        case 'wait':
          if (showResponse) {
            return (
              <WaitResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <WaitRequest args={args} />;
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
        case 'list_tools':
          if (showResponse) {
            return (
              <ListToolsResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <ListToolsRequest args={args} />;
        case 'respond_to_user':
          if (showResponse) {
            return (
              <FinalizeMessageResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <FinalizeMessageRequest args={args} />;
        case 'set_chat_title':
          if (showResponse) {
            return (
              <InitializeTaskResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <InitializeTaskRequest args={args} />;
        case 'update':
          if (showResponse) {
            return (
              <UpdateSystemResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <UpdateSystemRequest args={args} />;
        case 'create_api_key':
          if (showResponse) {
            return (
              <CreateApiKeyResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <CreateApiKeyRequest args={args} />;
        case 'preview_agent':
          if (showResponse) {
            return (
              <PreviewAgentResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <PreviewAgentRequest args={args} />;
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
      // For 'publish' action
      if (chatAction === 'publish') {
        if (showResponse) {
          return (
            <PublishPublicChatResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <PublishPublicChatRequest args={args} />;
      }
      // For 'unpublish' action
      if (chatAction === 'unpublish') {
        if (showResponse) {
          return (
            <UnpublishPublicChatResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <UnpublishPublicChatRequest args={args} />;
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
      if (isTaskAssignment(execution)) {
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

    // System - Task (unified: create, update, delete, clone, list, get)
    case 'p1_task': {
      const taskAction = (args as { action?: string }).action;
      if (taskAction === 'list_employees') {
        if (showResponse && execution.isError) return fallbackResponse;
        return (
          <EmployeeRosterPreview
            result={result}
            metadata={componentPreviewMeta}
            response={showResponse}
          />
        );
      }
      if (isTaskAssignment(execution)) {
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

      if (taskAction === 'pause_until') {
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
      if (taskAction === 'list_runs' || taskAction === 'get_run') {
        if (showResponse) {
          return (
            <InspectTaskRunsResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        const taskRunOutput = extractTypedOutput<{
          task?: { name?: string; description?: string; status?: string };
          run?: { status?: string; summary?: string };
          durable_state?: { status?: string; condition_label?: string | null };
        }>(result, componentPreviewMeta);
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
      // For list action
      if (taskAction === 'list') {
        if (showResponse) {
          return (
            <ListTasksResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <ListTasksRequest args={args} />;
      }
      // For get action
      if (taskAction === 'get') {
        if (showResponse) {
          return (
            <ViewTaskResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <ViewTaskRequest args={args} />;
      }
      // For delete action
      if (taskAction === 'delete') {
        if (showResponse) {
          return (
            <DeleteTaskResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <DeleteTaskRequest args={args} />;
      }
      // For create/update/clone, use CreateOrUpdateTask components
      if (!['create', 'update', 'clone'].includes(taskAction ?? '')) {
        return showResponse ? fallbackResponse : fallbackRequest;
      }
      if (showResponse) {
        return (
          <CreateOrUpdateTaskResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={componentPreviewMeta}
          />
        );
      }
      return <CreateOrUpdateTaskRequest args={args} />;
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
      isTimelinePreview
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
