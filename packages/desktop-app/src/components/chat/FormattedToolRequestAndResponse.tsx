import { resolveSessionAssetSrc } from '@/components/shared/SecureMedia';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';

import { memo, useEffect, useMemo, useState } from 'react';

import {
  LiveStream,
  P1BrowserInput,
  P1McpInput,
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
import { ToolPreviewPresentationProvider } from './shared/ToolPreviewPresentation';
import { buildExecuteToolsChildren } from './shared/executeToolsModel';
import { resolveTodoAction } from './shared/todoActions';
import {
  AppClickPreview,
  AppOpenRequestPreview,
  AppOpenResponsePreview,
  AppScrollPreview,
  AppTypePreview,
  AppViewPreview,
  BrowserCheckDownloadProgressPreview,
  BrowserClickPreview,
  BrowserDownloadPreview,
  BrowserJavaScriptPreview,
  BrowserJavaScriptResponsePreview,
  BrowserScrollPreview,
  BrowserSnapshotPreview,
  BrowserTypePreview,
  DesktopClickPreview,
  DesktopDragPreview,
  DesktopScreenshotPreview,
  DesktopScrollPreview,
  DesktopViewPreview,
  FileDeletePreview,
  FileUpdatePreview,
  FileWritePreview,
  TerminalActionTimelinePreview,
  TerminalSessionListPreview,
  TerminalSnapshotPreview,
  getLanguageFromPath,
} from './tool-previews';
import { EmployeeRosterPreview } from './tool-previews/EmployeeRosterPreview';
import { StandardToolPreview } from './tool-previews/StandardToolPreview';
import {
  StandardVisualActionPreview,
  isStandardVisualAction,
} from './tool-previews/StandardVisualActionPreview';
import { TimelinePreview } from './tool-previews/TimelinePreview';
import {
  useIsTimelineToolPreview,
  useTimelineToolPreview,
} from './tool-previews/TimelineToolPreviewContext';
import {
  ToolPreviewFocusProvider,
  resolveToolPreviewFocusTarget,
} from './tool-previews/preview-focus';
import { readableToolSummary } from './tool-previews/readable-tool-summary';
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
  CloseBrowserProfileResourcesRequest,
  CloseBrowserProfileResourcesResponse,
  CloseBrowserSessionRequest,
  CloseBrowserSessionResponse,
  CloseDesktopAppProfileResourcesRequest,
  CloseDesktopAppProfileResourcesResponse,
  CloseDesktopSessionRequest,
  CloseDesktopSessionResponse,
  CloseTerminalProfileResourcesRequest,
  CloseTerminalProfileResourcesResponse,
  CloseTerminalRequest,
  CloseTerminalResponse,
  CompareAgentVersionsRequest,
  CompareAgentVersionsResponse,
  // System (publishing)
  CreateApiKeyRequest,
  CreateApiKeyResponse,
  CreateOrUpdateAgentRequest,
  CreateOrUpdateAgentResponse,
  CreateOrUpdateBrowserProfileRequest,
  CreateOrUpdateBrowserProfileResponse,
  CreateOrUpdateDesktopAppProfileRequest,
  CreateOrUpdateDesktopAppProfileResponse,
  // System (tasks)
  CreateOrUpdateTaskRequest,
  CreateOrUpdateTaskResponse,
  CreateOrUpdateTerminalProfileRequest,
  CreateOrUpdateTerminalProfileResponse,
  // System (tools and MCP)
  CreateOrUpdateToolRequest,
  CreateOrUpdateToolResponse,
  // System (custom tools)
  CustomToolRequest,
  CustomToolResponse,
  DeleteDesktopAppProfileRequest,
  DeleteDesktopAppProfileResponse,
  DeleteTaskRequest,
  DeleteTaskResponse,
  DeleteTerminalProfileRequest,
  DeleteTerminalProfileResponse,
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
  GetAgentRequest,
  GetAgentResponse,
  GetAgentVersionRequest,
  GetAgentVersionResponse,
  GetAgentVersionsRequest,
  GetAgentVersionsResponse,
  GetBrowserProfileRequest,
  GetBrowserProfileResourcesRequest,
  GetBrowserProfileResourcesResponse,
  GetBrowserProfileResponse,
  GetBrowserProfileSessionsRequest,
  GetBrowserProfileSessionsResponse,
  GetDesktopAppProfileRequest,
  GetDesktopAppProfileResourcesRequest,
  GetDesktopAppProfileResourcesResponse,
  GetDesktopAppProfileResponse,
  GetTerminalProfileRequest,
  GetTerminalProfileResourcesRequest,
  GetTerminalProfileResourcesResponse,
  GetTerminalProfileResponse,
  GetTerminalProfileSessionsRequest,
  GetTerminalProfileSessionsResponse,
  InitializeTaskRequest,
  InitializeTaskResponse,
  InspectTaskRunsRequest,
  InspectTaskRunsResponse,
  IntegrateWithMcpRequest,
  IntegrateWithMcpResponse,
  LaunchBrowserProfileRequest,
  LaunchBrowserProfileResponse,
  LaunchTerminalProfileRequest,
  LaunchTerminalProfileResponse,
  // System (agents)
  ListAgentsRequest,
  ListAgentsResponse,
  // System (browser profiles)
  ListBrowserProfilesRequest,
  ListBrowserProfilesResponse,
  ListDesktopAppProfilesRequest,
  ListDesktopAppProfilesResponse,
  ListDesktopSessionsRequest,
  ListDesktopSessionsResponse,
  ListTasksRequest,
  ListTasksResponse,
  // System (terminal profiles)
  ListTerminalProfilesRequest,
  ListTerminalProfilesResponse,
  ListToolsRequest,
  ListToolsResponse,
  MarkTodoDoneRequest,
  MarkTodoDoneResponse,
  MobileDeviceRequest,
  MobileDeviceResponse,
  // Terminal
  OpenTerminalRequest,
  PhotosRequest,
  PhotosResponse,
  PreviewAgentRequest,
  PreviewAgentResponse,
  PublishLocalAgentRequest,
  PublishLocalAgentResponse,
  PublishPublicChatRequest,
  PublishPublicChatResponse,
  SearchMcpServersRequest,
  SearchMcpServersResponse,
  SpeakRequest,
  SpeakResponse,
  TerminalTypeRequest,
  TestAgentRequest,
  TestAgentResponse,
  TestToolRequest,
  TestToolResponse,
  UnpublishLocalAgentRequest,
  UnpublishLocalAgentResponse,
  UnpublishPublicChatRequest,
  UnpublishPublicChatResponse,
  // System (system)
  UpdateSystemRequest,
  UpdateSystemResponse,
  ViewSessionRequest,
  ViewSessionResponse,
  ViewTaskRequest,
  ViewTaskResponse,
  ViewTerminalRequest,
  ViewTodosRequest,
  ViewTodosResponse,
  WaitRequest,
  WaitResponse,
} from './tools';
import { hasVisiblePhotosRequestContent } from './tools/photosShared';
import { hasRenderableCustomToolRequest } from './tools/request/system/CustomToolRequest';
import { ComputerMetricsResponse } from './tools/response/system/ComputerMetricsResponse';
import { PauseUntilTaskPreview } from './tools/response/system/PauseUntilTaskPreview';
import {
  TaskAssignmentPreview,
  isTaskAssignment,
} from './tools/response/system/TaskAssignmentPreview';
import { extractTypedOutput } from './tools/shared';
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
      /^https?:\/\//i.test(trimmed) ||
      trimmed.startsWith('/')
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

  return undefined;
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
      (isError
        ? 'The action could not be completed. Open tool details for more information.'
        : title)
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

const resolveAppIdFromArgs = (
  args: Record<string, unknown> | undefined | null
): string | undefined => {
  if (!args || typeof args !== 'object') {
    return undefined;
  }
  const candidateKeys = ['appId', 'app_id', 'appId', 'bundle_id', 'app'] as const;
  for (const key of candidateKeys) {
    const rawValue = args[key];
    if (typeof rawValue === 'string') {
      const trimmed = rawValue.trim();
      if (trimmed.length > 0) {
        return trimmed;
      }
    }
  }
  return undefined;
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

// All first-party tools (p1_*) have formatted views - no need for a manual set
const FIRST_PARTY_TOOL_PREFIX = 'p1_';

const resolveExecutionToolId = (execution: ToolExecutionRecord): string => {
  const metadata =
    execution.metadata && typeof execution.metadata === 'object'
      ? (execution.metadata as Record<string, unknown>)
      : null;
  const normalizedToolName = normalizeToolIdentifier(execution.toolName);
  // Keep p1_custom executions on the custom renderer path even when metadata.resolvedToolId
  // points to a concrete custom tool id (e.g. custom_web_chatgpt).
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
  return resolveExecutionToolId(execution).startsWith(FIRST_PARTY_TOOL_PREFIX);
};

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
  const developerModeEnabled = useProviderSettingsStore(state => state.developerModeEnabled);
  const isTimelinePreview = useIsTimelineToolPreview();
  const timelinePreview = useTimelineToolPreview();
  const resolvedToolId = resolveExecutionToolId(execution);
  const toolId = (
    resolvedToolId === 'p1_todo' || resolvedToolId.startsWith('p1_todo_')
      ? 'p1_todo'
      : resolvedToolId
  ) as ToolId;
  const rawArgs = execution.arguments || {};
  const args = useMemo(() => {
    if (!isTimelinePreview || !rawArgs || typeof rawArgs !== 'object') {
      return rawArgs;
    }
    const timelineArgs = { ...(rawArgs as Record<string, unknown>) };
    delete timelineArgs.x_aglit_ai_tool_reason;
    return timelineArgs;
  }, [isTimelinePreview, rawArgs]);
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
  const executionAgentId =
    typeof execution.metadata?.agentId === 'string' ? execution.metadata.agentId : null;
  const executionSessionIdFromMetadata =
    typeof execution.metadata?.sessionId === 'string' ? execution.metadata.sessionId : null;
  const executionSessionId = sessionId ?? executionSessionIdFromMetadata;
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
        const sessionMatch = state.streams[executionSessionId]?.[trimmed];
        if (sessionMatch) {
          return sessionMatch;
        }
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
  const fallbackRequest =
    showApprovalFallback && !developerModeEnabled ? (
      <ApprovalRequestFallback
        args={argsRecord}
        reason={toTrimmedString(previewMeta?.toolReason) ?? toTrimmedString(previewMeta?.reason)}
      />
    ) : (
      renderFallbackSummary(fallbackTitle, execution.isError, previewMeta?.toolReason)
    );
  const fallbackResponse = renderFallbackSummary(
    fallbackTitle,
    execution.isError,
    previewMeta?.result ?? result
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
      const errorValue = output?.stderr ?? output?.error;
      const stdout =
        outputValue == null
          ? null
          : typeof outputValue === 'string'
            ? outputValue
            : JSON.stringify(outputValue, null, 2);
      const stderr = errorValue == null ? null : String(errorValue);

      return (
        <BrowserJavaScriptResponsePreview
          stdout={stdout}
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
        code={args.script || args.code || ''}
        reason={args.x_aglit_ai_tool_reason}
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
        url={args.url || ''}
        title={
          toTrimmedString(previewMeta?.actionLabel) ??
          toTrimmedString(execution.presentation?.actionLabel) ??
          undefined
        }
        icon={downloadIcon ? <ToolIcon src={downloadIcon} /> : null}
        fileName={(meta?.fileName as string | undefined) || args.file_name}
        reason={args.x_aglit_ai_tool_reason}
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
        streamId={args.streamId || (meta?.streamId as string) || ''}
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
  const standardVisualAction = argsRecord.action;
  if (isStandardVisualAction(typedToolId, standardVisualAction)) {
    const standardFrameSrc =
      previewFrame && typeof previewFrame.path === 'string'
        ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
        : extractScreenshotUrl(result, previewMeta);
    const standardOverlay =
      standardVisualAction === 'click' && previewFrame
        ? computeClickOverlay(argsRecord, previewFrame)
        : null;
    return (
      <StandardVisualActionPreview
        toolId={typedToolId}
        action={standardVisualAction}
        args={argsRecord}
        presentation={previewMeta}
        reason={toTrimmedString(argsRecord.x_aglit_ai_tool_reason) ?? undefined}
        frameSrc={standardFrameSrc}
        fallbackFrame={previewFrame}
        overlay={standardOverlay}
        streamId={previewStreamId}
        streamSessionId={previewStreamSessionId}
        streamLabel={previewStreamLabel}
        streamIcon={previewStreamIcon}
        resolveStreamById={effectiveResolveStreamById}
        resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? path}
      />
    );
  }
  // Persisted histories can contain retired tool identifiers.
  switch (typedToolId as TypedToolId | 'p1_custom') {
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
                agentId={executionAgentId}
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
      const terminalStreamId =
        terminalWindowId ??
        previewStreamId ??
        toTrimmedString(componentPreviewMeta?.streamId) ??
        toTrimmedString(meta?.streamId) ??
        soleTerminalPreviewStreamId;
      const terminalFrame =
        ((componentPreviewMeta?.latestFrame ??
          componentPreviewMeta?.afterFrame ??
          componentPreviewMeta?.frame ??
          meta?.latestFrame ??
          meta?.afterFrame ??
          meta?.frame) as VisualFrame | undefined) ?? null;
      const terminalOutput = (() => {
        // Opening a terminal returns verbose setup/audit text, not terminal output. The shared
        // tool shell already presents the action and keeps the structured identifiers available,
        // so timeline previews should render the compact empty-terminal state instead.
        if (action === 'open') return null;

        const typedTerminalOutput = extractTypedOutput<Record<string, unknown>>(
          result,
          componentPreviewMeta
        );
        const directCandidates = [
          typedTerminalOutput?.output,
          typedTerminalOutput?.content,
          typedTerminalOutput?.lastOutputPreview,
          resultRecord?.output,
          resultRecord?.content,
          componentPreviewMeta?.output,
          componentPreviewMeta?.content,
          componentPreviewMeta?.lastOutputPreview,
          terminalMeta?.output,
          terminalMeta?.content,
          terminalMeta?.lastOutputPreview,
          meta?.output,
          meta?.content,
          resultTerminalMeta?.output,
          resultTerminalMeta?.content,
          resultTerminalMeta?.lastOutputPreview,
        ];
        for (const candidate of directCandidates) {
          if (typeof candidate === 'string' && candidate.trim()) {
            return candidate;
          }
        }

        const contentItems = Array.isArray(resultRecord?.content) ? resultRecord.content : [];
        for (const item of contentItems) {
          if (!item || typeof item !== 'object') continue;
          const text = (item as Record<string, unknown>).text;
          if (typeof text !== 'string' || !text.trim()) continue;
          const businessText = text.split(/\n\n\*\*Explore Terminal History\*\*/iu)[0]?.trim();
          if (!businessText) continue;
          try {
            const parsed = JSON.parse(businessText) as Record<string, unknown>;
            const parsedOutput = parsed.output ?? parsed.content;
            if (typeof parsedOutput === 'string' && parsedOutput.trim()) {
              return parsedOutput;
            }
          } catch {
            return businessText;
          }
        }
        return null;
      })();
      const executedCommand =
        toTrimmedString(args.command) ??
        (action === 'type' ? toTrimmedString(args.text) : null) ??
        (action === 'change_directory' ? toTrimmedString(args.path) : null);
      const renderTerminalPreview = (commandCount?: number) => (
        <TerminalSnapshotPreview
          title={toTrimmedString(previewMeta?.displayName) ?? undefined}
          executedCommand={executedCommand}
          commandCount={commandCount}
          content={terminalOutput}
          windowId={terminalWindowId ?? undefined}
          terminalSessionId={terminalWindowId}
          frame={terminalFrame}
          streamLabel={previewStreamLabel}
          streamIcon={previewStreamIcon}
          streamId={terminalStreamId}
          streamSessionId={previewStreamSessionId ?? executionSessionId}
          resolveStreamById={effectiveResolveStreamById}
          resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? path}
          emptyWhenNoContent={isTimelinePreview && action === 'open'}
        />
      );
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
      const renderTerminalSessionList = () => (
        <TerminalSessionListPreview sessions={terminalSessions} />
      );

      if (isTimelinePreview) {
        if (action === 'list' && showResponse) {
          return renderTerminalSessionList();
        }
        return (
          <TerminalActionTimelinePreview
            action={action}
            command={executedCommand}
            output={terminalOutput}
            terminalId={terminalWindowId}
            sessions={terminalSessions}
            isError={execution.isError}
            isResponse={showResponse}
          />
        );
      }

      switch (action) {
        case 'open':
          if (showResponse) {
            return renderTerminalPreview();
          }
          return <OpenTerminalRequest args={args} />;
        case 'type':
        case 'run_command':
          if (showResponse) {
            return renderTerminalPreview();
          }
          return <TerminalTypeRequest args={args} />;
        case 'view':
        case 'snapshot': {
          if (!showResponse) {
            return <ViewTerminalRequest args={args} />;
          }
          return renderTerminalPreview();
        }
        case 'close':
          if (showResponse) {
            return (
              <CloseTerminalResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <CloseTerminalRequest args={args} />;
        case 'list':
          if (showResponse) {
            return renderTerminalSessionList();
          }
          return <ViewTerminalRequest args={args} />;
        default: {
          if (showResponse) {
            return renderTerminalPreview(meta?.commandCount as number | undefined);
          }
          return <ViewTerminalRequest args={args} />;
        }
      }
    }

    // Browser Tools - unified p1_browser with action discriminator
    case 'p1_browser': {
      const browserAction = (args as P1BrowserInput).action;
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
        case 'click': {
          const clickMeta =
            previewMeta ??
            ((result && typeof result === 'object'
              ? (result as Record<string, unknown>)._meta
              : undefined) as Record<string, unknown> | undefined);
          const clickX =
            typeof args.x === 'number'
              ? args.x
              : typeof clickMeta?.x === 'number'
                ? clickMeta.x
                : undefined;
          const clickY =
            typeof args.y === 'number'
              ? args.y
              : typeof clickMeta?.y === 'number'
                ? clickMeta.y
                : undefined;
          const frameSrc =
            previewFrame && typeof previewFrame.path === 'string'
              ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
              : null;
          const overlay =
            previewFrame && clickX !== undefined && clickY !== undefined
              ? computeClickOverlay(
                  {
                    ...clickMeta,
                    ...argsRecord,
                    x: clickX,
                    y: clickY,
                    coordinateSystem:
                      argsRecord.coordinateSystem ?? clickMeta?.coordinateSystem ?? 'viewport',
                  },
                  previewFrame
                )
              : null;
          const screenshotUrl = frameSrc ? undefined : extractScreenshotUrl(result, previewMeta);
          return (
            <BrowserClickPreview
              reason={args.x_aglit_ai_tool_reason as string | undefined}
              x={clickX}
              y={clickY}
              selector={
                (args.selector as string | undefined) ?? (clickMeta?.selector as string | undefined)
              }
              screenshotUrl={screenshotUrl}
              frameSrc={frameSrc}
              overlay={overlay}
              streamId={previewStreamId}
              streamSessionId={previewStreamSessionId}
              resolveStreamById={effectiveResolveStreamById}
              resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? path}
              displayName={toTrimmedString(previewMeta?.displayName) ?? undefined}
              actionLabel={toTrimmedString(previewMeta?.actionLabel) ?? undefined}
              appIcon={toTrimmedString(previewMeta?.appIcon) ?? undefined}
            />
          );
        }
        case 'type_text': {
          const frameSrc =
            previewFrame && typeof previewFrame.path === 'string'
              ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
              : extractScreenshotUrl(result, previewMeta);
          return (
            <BrowserTypePreview
              reason={args.x_aglit_ai_tool_reason as string | undefined}
              text={((args.text ?? args.value) as string | undefined) ?? ''}
              selector={args.selector as string | undefined}
              screenshotUrl={frameSrc}
              displayName={toTrimmedString(previewMeta?.displayName) ?? undefined}
              actionLabel={toTrimmedString(previewMeta?.actionLabel) ?? undefined}
              appIcon={toTrimmedString(previewMeta?.appIcon) ?? undefined}
            />
          );
        }
        case 'scroll': {
          const frameSrc =
            previewFrame && typeof previewFrame.path === 'string'
              ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
              : extractScreenshotUrl(result, previewMeta);
          return (
            <BrowserScrollPreview
              reason={args.x_aglit_ai_tool_reason as string | undefined}
              direction={args.direction as string | undefined}
              amount={(args.amount ?? args.distance) as number | undefined}
              screenshotUrl={frameSrc}
              displayName={toTrimmedString(previewMeta?.displayName) ?? undefined}
              actionLabel={toTrimmedString(previewMeta?.actionLabel) ?? undefined}
              appIcon={toTrimmedString(previewMeta?.appIcon) ?? undefined}
            />
          );
        }
        case 'view': {
          const frameSrc =
            previewFrame && typeof previewFrame.path === 'string'
              ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
              : extractScreenshotUrl(result, previewMeta);
          return (
            <BrowserSnapshotPreview
              reason={args.x_aglit_ai_tool_reason as string | undefined}
              url={(previewMeta?.url ?? args.url) as string | undefined}
              title={previewMeta?.title as string | undefined}
              screenshotUrl={frameSrc}
              displayName={toTrimmedString(previewMeta?.displayName) ?? undefined}
              actionLabel={toTrimmedString(previewMeta?.actionLabel) ?? undefined}
              appIcon={toTrimmedString(previewMeta?.appIcon) ?? undefined}
            />
          );
        }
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
          return <BrowserSelectFileRequest args={args} />;
        case 'download_file':
          return renderBrowserDownloadPreview();
        case 'check_download_progress':
          return renderBrowserCheckDownloadProgressPreview();
        default: {
          const frameSrc =
            previewFrame && typeof previewFrame.path === 'string'
              ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
              : extractScreenshotUrl(result, previewMeta);
          if (frameSrc) {
            return (
              <AppViewPreview
                appName={
                  previewWebsiteName ??
                  (previewMeta?.appName as string | undefined) ??
                  previewStream?.appName ??
                  'Browser'
                }
                reason={args.x_aglit_ai_tool_reason as string | undefined}
                screenshotUrl={frameSrc}
              />
            );
          }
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

        case 'view':
        case 'screenshot': {
          const frameSrc =
            previewFrame && typeof previewFrame.path === 'string'
              ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
              : undefined;
          const screenshotUrl = frameSrc ?? extractScreenshotUrl(result, previewMeta);
          const meta = previewMeta;
          const firstWindow = Array.isArray(meta?.windows)
            ? (meta.windows[0] as Record<string, unknown> | undefined)
            : undefined;
          const appName =
            (meta?.appName as string | undefined) ??
            previewStream?.appName ??
            argumentAppName ??
            undefined;
          const windowTitle =
            (meta?.windowTitle as string | undefined) ??
            (firstWindow?.title as string | undefined) ??
            previewStream?.windowName ??
            undefined;
          if (desktopAction === 'screenshot') {
            return (
              <DesktopScreenshotPreview
                reason={args.x_aglit_ai_tool_reason}
                screenshotUrl={screenshotUrl}
                displayId={meta?.displayId as number | undefined}
              />
            );
          }
          return (
            <DesktopViewPreview
              reason={args.x_aglit_ai_tool_reason}
              screenshotUrl={screenshotUrl}
              displayId={meta?.displayId as number | undefined}
              appName={appName}
              displayName={desktopDisplayName}
              actionLabel={desktopActionLabel}
              windowTitle={windowTitle}
              appIcon={desktopAppIcon}
              streamId={previewStreamId}
              streamSessionId={previewStreamSessionId}
              fallbackFrame={previewFrame}
              resolveStreamById={effectiveResolveStreamById}
              resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? path}
            />
          );
        }

        case 'click': {
          const meta =
            previewMeta ??
            ((result && typeof result === 'object'
              ? (result as Record<string, unknown>)._meta
              : undefined) as Record<string, unknown> | undefined);
          const beforeFrame = meta?.beforeFrame as VisualFrame | undefined;
          const latestFrame = (meta?.latestFrame || meta?.frame) as VisualFrame | undefined;
          const frameForPreview: VisualFrame | null =
            previewFrame ?? beforeFrame ?? latestFrame ?? null;
          const frameSrc =
            frameForPreview && typeof frameForPreview.path === 'string'
              ? (resolveSessionAssetSrc([frameForPreview.path]) ?? frameForPreview.path)
              : undefined;
          const overlay = frameForPreview ? computeClickOverlay(argsRecord, frameForPreview) : null;
          const screenshotUrl = frameSrc ? undefined : extractScreenshotUrl(result, previewMeta);
          const appId = resolveAppIdFromArgs(args as Record<string, unknown>);
          const appName =
            (meta?.appName as string | undefined) ??
            previewStream?.appName ??
            argumentAppName ??
            undefined;
          const streamLabel =
            previewStreamLabel ?? (meta?.windowTitle as string | undefined) ?? appName ?? undefined;
          const streamIcon =
            previewStreamIcon ?? (meta?.appIcon as string | undefined) ?? undefined;
          const x = typeof args.x === 'number' ? args.x : 0;
          const y = typeof args.y === 'number' ? args.y : 0;
          const clickType =
            (args.click_type as string | undefined) ||
            (args.clickType as string | undefined) ||
            (args.button as string | undefined);
          if (appId || appName) {
            return (
              <AppClickPreview
                appId={appId}
                appName={appName}
                reason={args.x_aglit_ai_tool_reason}
                x={x}
                y={y}
                screenshotUrl={screenshotUrl}
                frameSrc={frameSrc ?? null}
                appIcon={streamIcon ?? desktopAppIcon}
                displayName={desktopDisplayName}
                actionLabel={desktopActionLabel}
              />
            );
          }
          return (
            <DesktopClickPreview
              reason={args.x_aglit_ai_tool_reason}
              x={x}
              y={y}
              clickType={clickType}
              screenshotUrl={screenshotUrl}
              frameSrc={frameSrc ?? null}
              overlay={overlay ?? null}
              streamLabel={streamLabel}
              streamIcon={streamIcon}
              displayName={desktopDisplayName}
              actionLabel={desktopActionLabel}
              streamId={previewStreamId}
              streamSessionId={previewStreamSessionId}
              resolveStreamById={effectiveResolveStreamById}
              resolveAssetUrl={path => resolveSessionAssetSrc([path]) ?? path}
            />
          );
        }

        case 'scroll': {
          const meta =
            previewMeta ??
            ((result && typeof result === 'object'
              ? (result as Record<string, unknown>)._meta
              : undefined) as Record<string, unknown> | undefined);
          const beforeFrame = meta?.beforeFrame as VisualFrame | undefined;
          const latestFrame = (meta?.latestFrame || meta?.frame) as VisualFrame | undefined;
          const frameForPreview = previewFrame ?? beforeFrame ?? latestFrame;
          const frameSrc = frameForPreview?.path
            ? (resolveSessionAssetSrc([frameForPreview.path]) ?? frameForPreview.path)
            : undefined;
          const screenshotUrl = frameSrc ?? extractScreenshotUrl(result, previewMeta);
          const appId = resolveAppIdFromArgs(args as Record<string, unknown>);
          const appName = (meta?.appName as string | undefined) ?? argumentAppName ?? undefined;
          const direction = args.direction as string | undefined;
          const amount =
            (args.amount as number | undefined) ?? (args.distance as number | undefined);
          if (appId || appName) {
            return (
              <AppScrollPreview
                appId={appId}
                appName={appName}
                appIcon={desktopAppIcon}
                displayName={desktopDisplayName}
                actionLabel={desktopActionLabel}
                reason={args.x_aglit_ai_tool_reason}
                direction={direction}
                amount={amount}
                screenshotUrl={screenshotUrl}
              />
            );
          }
          return (
            <DesktopScrollPreview
              reason={args.x_aglit_ai_tool_reason}
              direction={direction}
              amount={amount}
              screenshotUrl={screenshotUrl}
            />
          );
        }

        case 'drag': {
          const frameSrc =
            previewFrame && typeof previewFrame.path === 'string'
              ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
              : undefined;
          const screenshotUrl = frameSrc ?? extractScreenshotUrl(result, previewMeta);
          return (
            <DesktopDragPreview
              reason={args.x_aglit_ai_tool_reason}
              startX={(args.startX ?? args.start_x) as number | undefined}
              startY={(args.startY ?? args.start_y) as number | undefined}
              endX={(args.endX ?? args.end_x) as number | undefined}
              endY={(args.endY ?? args.end_y) as number | undefined}
              screenshotUrl={screenshotUrl}
            />
          );
        }

        case 'type': {
          const frameSrc =
            previewFrame && typeof previewFrame.path === 'string'
              ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
              : undefined;
          const screenshotUrl = frameSrc ?? extractScreenshotUrl(result, previewMeta);
          const meta = previewMeta;
          const appId = resolveAppIdFromArgs(args as Record<string, unknown>);
          return (
            <AppTypePreview
              appId={appId}
              appName={
                (meta?.appName as string | undefined) ??
                previewStream?.appName ??
                argumentAppName ??
                undefined
              }
              appIcon={desktopAppIcon}
              displayName={desktopDisplayName}
              actionLabel={desktopActionLabel}
              text={(args.text as string | undefined) || (args.value as string | undefined) || ''}
              reason={args.x_aglit_ai_tool_reason}
              screenshotUrl={screenshotUrl}
            />
          );
        }

        case 'move_cursor':
          return (
            <DesktopClickPreview
              reason={args.x_aglit_ai_tool_reason}
              x={typeof args.x === 'number' ? args.x : 0}
              y={typeof args.y === 'number' ? args.y : 0}
              screenshotUrl={undefined}
            />
          );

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
                _meta={componentPreviewMeta}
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
        default:
          return showResponse ? fallbackResponse : fallbackRequest;
      }
    }

    // System - Agent (unified: create, update, delete, clone, import, get, list, test)
    case 'p1_agent': {
      const agentAction = (args as { action?: string }).action;
      if (agentAction === 'list') {
        if (showResponse) {
          return (
            <ListAgentsResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <ListAgentsRequest args={args} />;
      }
      if (agentAction === 'get') {
        if (showResponse) {
          return (
            <GetAgentResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <GetAgentRequest args={args} />;
      }
      if (
        agentAction === 'create' ||
        agentAction === 'update' ||
        agentAction === 'delete' ||
        agentAction === 'clone' ||
        agentAction === 'import'
      ) {
        if (showResponse) {
          return (
            <CreateOrUpdateAgentResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <CreateOrUpdateAgentRequest args={args} />;
      }
      if (agentAction === 'test') {
        if (showResponse) {
          return (
            <TestAgentResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <TestAgentRequest args={args} />;
      }
      if (agentAction === 'create_api_key') {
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
      }
      // Version actions (consolidated from p1_system_agent_version)
      if (agentAction === 'list_versions') {
        if (showResponse) {
          return (
            <GetAgentVersionsResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <GetAgentVersionsRequest args={args} />;
      }
      if (agentAction === 'get_version') {
        if (showResponse) {
          return (
            <GetAgentVersionResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <GetAgentVersionRequest args={args} />;
      }
      if (agentAction === 'compare_versions') {
        if (showResponse) {
          return (
            <CompareAgentVersionsResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <CompareAgentVersionsRequest args={args} />;
      }
      // Store actions (consolidated from p1_system_agent_store)
      if (agentAction === 'publish') {
        if (showResponse) {
          return (
            <PublishLocalAgentResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <PublishLocalAgentRequest args={args} />;
      }
      if (agentAction === 'unpublish') {
        if (showResponse) {
          return (
            <UnpublishLocalAgentResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <UnpublishLocalAgentRequest args={args} />;
      }
      if (agentAction === 'preview') {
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
      }
      // New agent actions can reach the UI before a dedicated preview is added. Approval
      // dialogs must still show their safe request fields instead of mounting an empty pane.
      return showResponse ? fallbackResponse : fallbackRequest;
    }

    // System - Profile (browser/terminal/desktop)
    case 'p1_profile': {
      const profileType = (args as { profile?: string }).profile;
      const profileAction = (args as { action?: string }).action;
      const resolvedArgs = {
        ...(typeof (args as any).args === 'object' ? (args as any).args : {}),
        ...args,
      };
      delete (resolvedArgs as { args?: unknown }).args;

      if (profileType === 'browser') {
        const actionComponents: Record<
          string,
          { request: React.ReactNode; response: React.ReactNode }
        > = {
          list: {
            request: <ListBrowserProfilesRequest args={resolvedArgs} />,
            response: (
              <ListBrowserProfilesResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          get: {
            request: <GetBrowserProfileRequest args={resolvedArgs} />,
            response: (
              <GetBrowserProfileResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          create: {
            request: <CreateOrUpdateBrowserProfileRequest args={resolvedArgs} />,
            response: (
              <CreateOrUpdateBrowserProfileResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          update: {
            request: <CreateOrUpdateBrowserProfileRequest args={resolvedArgs} />,
            response: (
              <CreateOrUpdateBrowserProfileResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          launch: {
            request: <LaunchBrowserProfileRequest args={resolvedArgs} />,
            response: (
              <LaunchBrowserProfileResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          list_sessions: {
            request: <GetBrowserProfileSessionsRequest args={resolvedArgs} />,
            response: (
              <GetBrowserProfileSessionsResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          get_sessions: {
            request: <GetBrowserProfileSessionsRequest args={resolvedArgs} />,
            response: (
              <GetBrowserProfileSessionsResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          get_resources: {
            request: <GetBrowserProfileResourcesRequest args={resolvedArgs} />,
            response: (
              <GetBrowserProfileResourcesResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          close_resources: {
            request: <CloseBrowserProfileResourcesRequest args={resolvedArgs} />,
            response: (
              <CloseBrowserProfileResourcesResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          close_session: {
            request: <CloseBrowserSessionRequest args={resolvedArgs} />,
            response: (
              <CloseBrowserSessionResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
        };
        const component = profileAction ? actionComponents[profileAction] : null;
        if (!component) return showResponse ? fallbackResponse : fallbackRequest;
        return (showResponse ? component.response : component.request) as React.ReactElement | null;
      }

      if (profileType === 'terminal') {
        const actionComponents: Record<
          string,
          { request: React.ReactNode; response: React.ReactNode }
        > = {
          list: {
            request: <ListTerminalProfilesRequest args={resolvedArgs} />,
            response: (
              <ListTerminalProfilesResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          get: {
            request: <GetTerminalProfileRequest args={resolvedArgs} />,
            response: (
              <GetTerminalProfileResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          create: {
            request: <CreateOrUpdateTerminalProfileRequest args={resolvedArgs} />,
            response: (
              <CreateOrUpdateTerminalProfileResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          update: {
            request: <CreateOrUpdateTerminalProfileRequest args={resolvedArgs} />,
            response: (
              <CreateOrUpdateTerminalProfileResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          delete: {
            request: <DeleteTerminalProfileRequest args={resolvedArgs} />,
            response: (
              <DeleteTerminalProfileResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          launch: {
            request: <LaunchTerminalProfileRequest args={resolvedArgs} />,
            response: (
              <LaunchTerminalProfileResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          list_sessions: {
            request: <GetTerminalProfileSessionsRequest args={resolvedArgs} />,
            response: (
              <GetTerminalProfileSessionsResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          get_sessions: {
            request: <GetTerminalProfileSessionsRequest args={resolvedArgs} />,
            response: (
              <GetTerminalProfileSessionsResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          get_resources: {
            request: <GetTerminalProfileResourcesRequest args={resolvedArgs} />,
            response: (
              <GetTerminalProfileResourcesResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          close_resources: {
            request: <CloseTerminalProfileResourcesRequest args={resolvedArgs} />,
            response: (
              <CloseTerminalProfileResourcesResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
        };
        const component = profileAction ? actionComponents[profileAction] : null;
        if (!component) return showResponse ? fallbackResponse : fallbackRequest;
        return (showResponse ? component.response : component.request) as React.ReactElement | null;
      }

      if (profileType === 'desktop') {
        const actionComponents: Record<
          string,
          { request: React.ReactNode; response: React.ReactNode }
        > = {
          list: {
            request: <ListDesktopAppProfilesRequest args={resolvedArgs} />,
            response: (
              <ListDesktopAppProfilesResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          get: {
            request: <GetDesktopAppProfileRequest args={resolvedArgs} />,
            response: (
              <GetDesktopAppProfileResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          create: {
            request: <CreateOrUpdateDesktopAppProfileRequest args={resolvedArgs} />,
            response: (
              <CreateOrUpdateDesktopAppProfileResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          update: {
            request: <CreateOrUpdateDesktopAppProfileRequest args={resolvedArgs} />,
            response: (
              <CreateOrUpdateDesktopAppProfileResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          delete: {
            request: <DeleteDesktopAppProfileRequest args={resolvedArgs} />,
            response: (
              <DeleteDesktopAppProfileResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          get_resources: {
            request: <GetDesktopAppProfileResourcesRequest args={resolvedArgs} />,
            response: (
              <GetDesktopAppProfileResourcesResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          close_resources: {
            request: <CloseDesktopAppProfileResourcesRequest args={resolvedArgs} />,
            response: (
              <CloseDesktopAppProfileResourcesResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          list_sessions: {
            request: <ListDesktopSessionsRequest args={resolvedArgs} />,
            response: (
              <ListDesktopSessionsResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
          close_session: {
            request: <CloseDesktopSessionRequest args={resolvedArgs} />,
            response: (
              <CloseDesktopSessionResponse
                args={resolvedArgs}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            ),
          },
        };
        const component = profileAction ? actionComponents[profileAction] : null;
        if (!component) return showResponse ? fallbackResponse : fallbackRequest;
        return (showResponse ? component.response : component.request) as React.ReactElement | null;
      }

      return showResponse ? fallbackResponse : fallbackRequest;
    }

    // MCP Tools (unified: search, integrate, list, get, create, delete, status, etc.)
    case 'p1_mcp': {
      const mcpAction = (args as P1McpInput).action;
      switch (mcpAction) {
        case 'search':
          if (showResponse) {
            return (
              <SearchMcpServersResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <SearchMcpServersRequest args={args} />;
        case 'integrate':
          if (showResponse) {
            return (
              <IntegrateWithMcpResponse
                args={args}
                result={result}
                isError={execution.isError}
                _meta={componentPreviewMeta}
              />
            );
          }
          return <IntegrateWithMcpRequest args={args} />;
        case 'list':
        case 'get':
        case 'create':
        case 'delete':
        case 'status':
        case 'status_summary':
        case 'oauth':
        case 'reconnect':
        default:
          // Use fallback for other actions
          return showResponse ? fallbackResponse : fallbackRequest;
      }
    }

    // System - Tool (unified: create, update, delete, clone, test)
    case 'p1_tool': {
      const toolAction = (args as { action?: string }).action;
      if (toolAction === 'test') {
        if (showResponse) {
          return (
            <TestToolResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <TestToolRequest args={args} />;
      }
      // For create/update/delete/clone, use CreateOrUpdateTool components
      if (showResponse) {
        return (
          <CreateOrUpdateToolResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={componentPreviewMeta}
          />
        );
      }
      return <CreateOrUpdateToolRequest args={args} />;
    }

    // System - Chat (unified: send_message, send_messages, view, publish, unpublish)
    case 'p1_chat': {
      const chatAction = (args as { action?: string }).action;
      // For 'view' action, use the ViewSession components
      if (chatAction === 'view') {
        if (showResponse) {
          return (
            <ViewSessionResponse
              args={args}
              result={result}
              isError={execution.isError}
              _meta={componentPreviewMeta}
            />
          );
        }
        return <ViewSessionRequest args={args} />;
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
        return (
          <EmployeeRosterPreview
            result={result}
            metadata={componentPreviewMeta}
            isError={execution.isError}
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
            agentId={executionAgentId}
            sessionId={executionSessionId}
            workspaceId={
              typeof execution.metadata?.workspaceId === 'string'
                ? execution.metadata.workspaceId
                : undefined
            }
            deviceId={
              typeof execution.metadata?.deviceId === 'string'
                ? execution.metadata.deviceId
                : undefined
            }
          />
        );
      }
      return showResponse ? fallbackResponse : fallbackRequest;
    }

    // System - Task (unified: create, update, delete, clone, list, get)
    case 'p1_task': {
      const taskAction = (args as { action?: string }).action;
      if (taskAction === 'list_employees') {
        return (
          <EmployeeRosterPreview
            result={result}
            metadata={componentPreviewMeta}
            isError={execution.isError}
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
            agentId={executionAgentId}
            sessionId={executionSessionId}
            workspaceId={
              typeof execution.metadata?.workspaceId === 'string'
                ? execution.metadata.workspaceId
                : undefined
            }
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
    const { previewRef, execution } = useVisibleFilePreviewExecution(
      inputProps.execution,
      previewSessionId,
      isTimelinePreview
    );
    const props = { ...inputProps, execution };
    const resolvePresentation = useToolPresentationStore(state => state.resolvePresentation);
    const presentation = useMemo(
      () => resolvePresentation({ execution: props.execution }),
      [props.execution, resolvePresentation]
    );
    const previewMeta = resolveToolPreviewMetadata(props.execution);
    const args =
      props.execution.arguments && typeof props.execution.arguments === 'object'
        ? (props.execution.arguments as Record<string, unknown>)
        : undefined;
    const showRequest = props.showRequest === true;
    const showResponse = props.showResponse !== false;
    const hasResponseData = props.execution.result != null || props.execution.isError === true;
    const hasBackendProof = Boolean(
      showResponse && extractScreenshotUrl(props.execution.result, previewMeta)
    );
    const target = hasBackendProof
      ? resolveToolPreviewFocusTarget({ args, metadata: previewMeta })
      : null;
    const executionMetadata =
      props.execution.metadata && typeof props.execution.metadata === 'object'
        ? (props.execution.metadata as Record<string, unknown>)
        : undefined;
    const agentId = toTrimmedString(executionMetadata?.agentId) ?? undefined;
    const executionSessionId =
      props.sessionId ?? toTrimmedString(executionMetadata?.sessionId) ?? undefined;
    const previewContent =
      // A timeline card advances from request to response; it never stacks both.
      isTimelinePreview && showRequest && showResponse ? (
        <TimelinePreview
          request={<FormattedToolRequestAndResponseContent {...props} showResponse={false} />}
          response={
            hasResponseData ? (
              <FormattedToolRequestAndResponseContent {...props} showResponse={true} />
            ) : null
          }
        />
      ) : showRequest && showResponse ? (
        <div className="space-y-2">
          <div data-tool-preview-request>
            <FormattedToolRequestAndResponseContent {...props} showResponse={false} />
          </div>
          {hasResponseData ? (
            <div data-tool-preview-response>
              <FormattedToolRequestAndResponseContent {...props} showResponse={true} />
            </div>
          ) : null}
        </div>
      ) : (
        <FormattedToolRequestAndResponseContent {...props} />
      );

    return (
      <ToolPreviewFocusProvider
        target={target}
        agentId={agentId}
        sessionId={executionSessionId ?? undefined}
      >
        <ToolPreviewPresentationProvider presentation={presentation}>
          <div ref={previewRef} className="min-h-0 w-full">
            {previewContent}
          </div>
        </ToolPreviewPresentationProvider>
      </ToolPreviewFocusProvider>
    );
  }
);
FormattedToolRequestAndResponse.displayName = 'FormattedToolRequestAndResponse';
