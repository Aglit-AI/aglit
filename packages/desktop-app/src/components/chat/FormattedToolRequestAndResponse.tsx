import { memo, useMemo } from 'react';

import {
  LiveStream,
  ToolExecutionRecord,
  ToolId,
  VisualFrame,
  deriveStreamTitle,
} from '@aglit-ai/types';

import { resolveSessionAssetSrc } from '../../utils/sessionAssetUtils';
import {
  AppClickPreview,
  AppOpenRequestPreview,
  AppOpenResponsePreview,
  AppScrollPreview,
  AppTypePreview,
  AppViewPreview,
  BrowserCheckDownloadProgressPreview,
  BrowserDownloadPreview,
  BrowserJavaScriptPreview,
  BrowserJavaScriptResponsePreview,
  DesktopClickPreview,
  DesktopDragPreview,
  DesktopScrollPreview,
  DesktopViewPreview,
  FileDeletePreview,
  FileUpdatePreview,
  FileViewPreview,
  FileWritePreview,
  TerminalSnapshotPreview,
  getLanguageFromPath,
} from './tool-previews';
import { normalizeToolIdentifier } from './toolIdentifiers';
// New tool components - organized by provider and request/response
import {
  // System (todos + wait)
  AddTodosRequest,
  AddTodosResponse,
  BrowserCloseTabRequest,
  BrowserCloseTabResponse,
  BrowserElectronLogsRequest,
  BrowserElectronLogsResponse,
  BrowserListBrowsersRequest,
  BrowserListBrowsersResponse,
  BrowserListTabsRequest,
  BrowserListTabsResponse,
  // Browser
  BrowserNavigateRequest,
  BrowserNavigateResponse,
  BrowserNavigateWithNetworkLogsRequest,
  BrowserNavigateWithNetworkLogsResponse,
  BrowserOpenElectronRequest,
  BrowserOpenElectronResponse,
  BrowserSelectFileRequest,
  BrowserSelectFileResponse,
  BrowserSwitchTabRequest,
  BrowserSwitchTabResponse,
  BrowserViewLogsRequest,
  BrowserViewLogsResponse,
  ClearEvaluationRequest,
  ClearEvaluationResponse,
  CloseBrowserProfileResourcesRequest,
  CloseBrowserProfileResourcesResponse,
  CloseBrowserSessionRequest,
  CloseBrowserSessionResponse,
  CloseDesktopAppProfileResourcesRequest,
  CloseDesktopAppProfileResourcesResponse,
  CloseTerminalProfileResourcesRequest,
  CloseTerminalProfileResourcesResponse,
  CloseTerminalRequest,
  CloseTerminalResponse,
  CloseTerminalSessionRequest,
  CloseTerminalSessionResponse,
  CompareAgentVersionsRequest,
  CompareAgentVersionsResponse,
  ContactsRequest,
  ContactsResponse,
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
  DeleteAgentRequest,
  DeleteAgentResponse,
  DeleteBrowserProfileRequest,
  DeleteBrowserProfileResponse,
  DeleteDesktopAppProfileRequest,
  DeleteDesktopAppProfileResponse,
  DeleteTaskRequest,
  DeleteTaskResponse,
  DeleteTerminalProfileRequest,
  DeleteTerminalProfileResponse,
  // Desktop
  DesktopCloseRequest,
  DesktopCloseResponse,
  DesktopFocusWindowRequest,
  DesktopFocusWindowResponse,
  DesktopGetCursorPositionRequest,
  DesktopGetCursorPositionResponse,
  DesktopGetDisplaysRequest,
  DesktopGetDisplaysResponse,
  DesktopListOpenApplicationsRequest,
  DesktopListOpenApplicationsResponse,
  DesktopMenuStructureRequest,
  DesktopMenuStructureResponse,
  DesktopSelectMenuRequest,
  DesktopSelectMenuResponse,
  DesktopSetBoundsRequest,
  DesktopSetBoundsResponse,
  DesktopStartRecordingRequest,
  DesktopStartRecordingResponse,
  DesktopStopRecordingRequest,
  DesktopStopRecordingResponse,
  // App
  ExecuteApplescriptRequest,
  ExecuteApplescriptResponse,
  // System (execute tools)
  ExecuteToolRequest,
  ExecuteToolResponse,
  ExecuteToolsRequest,
  ExecuteToolsResponse,
  FileAnnotateRequest,
  FileAnnotateResponse,
  // File
  FileImageAnalyzeRequest,
  FileImageAnalyzeResponse,
  // System (finalize, speak)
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
  // System (evaluation)
  GetEvaluationRequest,
  GetEvaluationResponse,
  GetTerminalProfileRequest,
  GetTerminalProfileResourcesRequest,
  GetTerminalProfileResourcesResponse,
  GetTerminalProfileResponse,
  GetTerminalProfileSessionsRequest,
  GetTerminalProfileSessionsResponse,
  ImportAgentRequest,
  ImportAgentResponse,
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
  // System (session management)
  ListBrowserSessionsRequest,
  ListBrowserSessionsResponse,
  // System (desktop app profiles)
  ListDesktopAppProfilesRequest,
  ListDesktopAppProfilesResponse,
  ListTasksRequest,
  ListTasksResponse,
  // System (terminal profiles)
  ListTerminalProfilesRequest,
  ListTerminalProfilesResponse,
  ListTerminalSessionsRequest,
  ListTerminalSessionsResponse,
  ListToolNamesRequest,
  ListToolNamesResponse,
  ListToolsRequest,
  ListToolsResponse,
  MakeCallRequest,
  MakeCallResponse,
  MapsRequest,
  MapsResponse,
  MarkTodoDoneRequest,
  MarkTodoDoneResponse,
  NotesRequest,
  NotesResponse,
  // Terminal
  OpenTerminalRequest,
  OpenTerminalResponse,
  PhotosRequest,
  PhotosResponse,
  PreviewAgentRequest,
  PreviewAgentResponse,
  PublishLocalAgentRequest,
  PublishLocalAgentResponse,
  PublishPublicChatRequest,
  PublishPublicChatResponse,
  RemindersRequest,
  RemindersResponse,
  SearchMcpServersRequest,
  SearchMcpServersResponse,
  SpeakRequest,
  SpeakResponse,
  TerminalTypeRequest,
  TerminalTypeResponse,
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
  ViewTodosRequest,
  ViewTodosResponse,
  WaitRequest,
  WaitResponse,
} from './tools';
import { computeClickOverlay, resolveToolPreviewFrame } from './utils/toolPreview';

interface FormattedToolRequestAndResponseProps {
  execution: ToolExecutionRecord;
  showResponse?: boolean;
  liveStreams?: LiveStream[];
  resolveStreamById?: (streamId: string) => LiveStream | null;
  /** When true, hides live stream previews in tool-specific components (for use in dialogs with separate stream view) */
  hideStreamPreview?: boolean;
}

const EMPTY_STREAMS: LiveStream[] = [];

// Helper to extract screenshot URL from result
const extractScreenshotUrl = (
  result: unknown,
  metadata?: Record<string, unknown>
): string | undefined => {
  if (metadata) {
    const candidates = [
      metadata.screenshotPath,
      metadata.latestScreenshot,
      metadata.sessionAssetUri,
      metadata.thumbnailPath,
      (metadata._meta as Record<string, unknown>)?.screenshotPath,
      (metadata._meta as Record<string, unknown>)?.sessionAssetUri,
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        const resolved = resolveSessionAssetSrc([candidate]);
        if (resolved) return resolved;
      }
    }
  }

  if (result && typeof result === 'object') {
    const r = result as Record<string, unknown>;
    const meta = r._meta as Record<string, unknown> | undefined;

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
    ];

    for (const candidate of resultCandidates) {
      if (typeof candidate === 'string' && candidate.trim()) {
        const resolved = resolveSessionAssetSrc([candidate]);
        if (resolved) return resolved;
      }
    }
  }

  return undefined;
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

export const hasFormattedView = (execution: ToolExecutionRecord): boolean => {
  // All first-party tools have formatted views - check if it's a TypedToolId (p1_ prefix)
  return execution.toolName.startsWith(FIRST_PARTY_TOOL_PREFIX);
};

function FormattedToolRequestAndResponseComponent({
  execution,
  showResponse = true,
  liveStreams = EMPTY_STREAMS,
  resolveStreamById,
  hideStreamPreview = false,
}: FormattedToolRequestAndResponseProps): React.ReactElement | null {
  const toolId = execution.toolName as ToolId;
  const args = execution.arguments || {};
  const result = execution.result;
  const argsRecord = useMemo(() => {
    if (execution.arguments && typeof execution.arguments === 'object') {
      return execution.arguments as Record<string, any>;
    }
    return {};
  }, [execution.arguments]);
  const normalizedToolId = useMemo(() => {
    const resolved = (execution.metadata as Record<string, unknown> | undefined)?.resolvedToolId;
    const rawId =
      typeof resolved === 'string' && resolved.trim().length > 0 ? resolved : execution.toolName;
    return normalizeToolIdentifier(rawId);
  }, [execution.metadata, execution.toolName]);
  const previewMeta = useMemo(() => {
    // Try direct _meta first
    const directMeta = (execution as Record<string, unknown>)._meta;
    if (directMeta && typeof directMeta === 'object') {
      return directMeta as Record<string, any>;
    }
    // Fallback to fullToolData.response._meta (the stored JSON file structure)
    const fullToolData = (execution as Record<string, unknown>).fullToolData as
      | Record<string, unknown>
      | undefined;
    const responseMeta =
      fullToolData?.response && typeof fullToolData.response === 'object'
        ? ((fullToolData.response as Record<string, unknown>)._meta as
            | Record<string, unknown>
            | undefined)
        : undefined;
    return responseMeta && typeof responseMeta === 'object'
      ? (responseMeta as Record<string, any>)
      : undefined;
  }, [execution]);
  const previewResolution = useMemo(() => {
    if (!normalizedToolId) {
      return null;
    }
    return resolveToolPreviewFrame({
      normalizedToolId,
      args: argsRecord,
      metadata: previewMeta,
      streams: liveStreams,
      resolveStreamById,
    });
  }, [normalizedToolId, argsRecord, previewMeta, liveStreams, resolveStreamById]);
  // When hideStreamPreview is true, don't resolve stream frames (for dialogs with separate stream view)
  const previewFrame = hideStreamPreview ? null : (previewResolution?.frame ?? null);
  const previewStream = hideStreamPreview ? null : (previewResolution?.stream ?? null);
  const previewStreamLabel = hideStreamPreview
    ? null
    : previewStream
      ? deriveStreamTitle(previewStream.appName, previewStream.windowName)
      : (previewResolution?.metadataLabel ?? null);
  const previewStreamIcon = hideStreamPreview ? null : (previewResolution?.streamIcon ?? null);

  // Standard field names - all tools should use these
  const filePath = args.file_path as string | undefined;
  const content = args.content as string | undefined;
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
    (args.previewDiff as string | undefined) ??
    (args.diff as string | undefined);

  const resultContent = useMemo(() => {
    if (!result) return null;
    if (typeof result === 'string') return result;
    if (typeof result === 'object') {
      const r = result as Record<string, unknown>;
      if ('content' in r) return r.content as string;
      if ('output' in r) return r.output as string;
      if ('text' in r) return r.text as string;
      if ('data' in r) return r.data as string;
    }
    return null;
  }, [result]);

  switch (toolId) {
    // File Tools
    case 'p1_file_write':
      if (!filePath) return null;
      return <FileWritePreview filePath={filePath} content={content || ''} language={language} />;

    case 'p1_file_update':
      if (!filePath) return null;
      return (
        <FileUpdatePreview filePath={filePath} diff={diff} content={content} language={language} />
      );

    case 'p1_file_delete':
      if (!filePath) return null;
      return <FileDeletePreview filePath={filePath} />;

    case 'p1_file_view':
      if (!filePath) return null;
      return (
        <FileViewPreview
          filePath={filePath}
          content={showResponse ? (resultContent ?? undefined) : undefined}
          language={language}
        />
      );

    // Terminal Tools - use blob-based approach where components handle their own typing
    case 'p1_terminal_open_terminal':
      if (showResponse) {
        return (
          <OpenTerminalResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <OpenTerminalRequest args={args} />;

    case 'p1_terminal_type':
      if (showResponse) {
        return (
          <TerminalTypeResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <TerminalTypeRequest args={args} />;

    case 'p1_terminal_view_terminal': {
      const meta = (
        result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
      ) as Record<string, unknown> | undefined;
      return (
        <TerminalSnapshotPreview
          reason={args.reason}
          commandCount={meta?.commandCount as number | undefined}
          windowId={args.windowId || args.windowId || (meta?.windowId as string | undefined)}
        />
      );
    }

    case 'p1_terminal_close_terminal':
      if (showResponse) {
        return (
          <CloseTerminalResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <CloseTerminalRequest args={args} />;

    // Browser Tools
    case 'p1_browser_navigate':
    case 'p1_browser_open_tab':
      if (showResponse) {
        return (
          <BrowserNavigateResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <BrowserNavigateRequest args={args} />;

    case 'p1_browser_execute_javascript': {
      if (showResponse) {
        // Response tab: show only stdout/stderr from the execution
        let stdout: string | null = null;
        let stderr: string | null = null;

        // Try multiple sources for the result data:
        // 1. previewMeta.result (first-party tools nest data in _meta.result)
        // 2. result.content array (MCP format)
        // 3. result as string (direct text)
        const metaResult = previewMeta?.result as Record<string, unknown> | undefined;
        if (metaResult) {
          stdout = (metaResult.stdout as string) ?? (metaResult.result as string) ?? null;
          stderr = (metaResult.stderr as string) ?? (metaResult.error as string) ?? null;
        } else if (result && typeof result === 'object') {
          const r = result as Record<string, unknown>;
          // Check for content array (MCP format) and parse the JSON text
          if (Array.isArray(r.content)) {
            const textItem = r.content.find(
              (c: unknown) =>
                c && typeof c === 'object' && (c as Record<string, unknown>).type === 'text'
            ) as Record<string, unknown> | undefined;
            if (textItem?.text && typeof textItem.text === 'string') {
              try {
                const parsed = JSON.parse(textItem.text);
                stdout = parsed.stdout ?? parsed.result ?? null;
                stderr = parsed.stderr ?? parsed.error ?? null;
              } catch {
                stdout = textItem.text;
              }
            }
          }
        } else if (typeof result === 'string') {
          // result might be the text directly
          try {
            const parsed = JSON.parse(result);
            stdout = parsed.stdout ?? parsed.result ?? null;
            stderr = parsed.stderr ?? parsed.error ?? null;
          } catch {
            stdout = result;
          }
        }

        return <BrowserJavaScriptResponsePreview stdout={stdout} stderr={stderr} />;
      }
      // Request tab: show only the code
      return (
        <BrowserJavaScriptPreview code={args.script || args.code || ''} reason={args.reason} />
      );
    }

    case 'p1_browser_download_file': {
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
      return (
        <BrowserDownloadPreview
          url={args.url || ''}
          fileName={(meta?.fileName as string | undefined) || args.file_name}
          reason={args.reason || args.x_aglit_ai_tool_reason}
          streamId={meta?.streamId as string | undefined}
          filePath={meta?.filePath as string | undefined}
          isError={isError}
          errorMessage={isError ? errorText : undefined}
        />
      );
    }

    case 'p1_browser_check_download_progress': {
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
    }

    case 'p1_desktop_open': {
      const reason =
        (args.reason as string | undefined) || (args.x_aglit_ai_tool_reason as string | undefined);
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
      const argumentAppId =
        (args.appId as string | undefined) ||
        (args.bundleId as string | undefined) ||
        ((args as Record<string, unknown>).app_id as string | undefined);
      const argumentAppName = args.appName as string | undefined;

      if (!showResponse) {
        return (
          <AppOpenRequestPreview
            appId={argumentAppId}
            appName={argumentAppName}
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
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      const frameSrc =
        previewFrame && typeof previewFrame.path === 'string'
          ? (resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path)
          : undefined;
      const summary = extractTextSummary(result);
      const launchConfirmed = meta?.launchConfirmed as boolean | undefined;
      const frontmost = meta?.frontmost as boolean | null | undefined;
      const resolvedAppId =
        (meta?.appId as string | undefined) ||
        (meta?.desktopAppleBundleId as string | undefined) ||
        argumentAppId;
      const resolvedAppName = (meta?.appName as string | undefined) || argumentAppName;
      const success =
        (meta?.success as boolean | undefined) ?? (execution?.isError ? false : undefined) ?? true;
      const liveStreamEnabled = Boolean(meta?.desktopAppleBundleId || meta?.appId || argumentAppId);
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
          activateApp={activateAppArg ?? false}
          liveStreamEnabled={liveStreamEnabled}
          launchConfirmed={launchConfirmed}
          frontmost={frontmost}
          success={success}
          summary={summary}
          message={message}
          screenshotUrl={screenshotUrl}
          streamFrameSrc={frameSrc ?? screenshotUrl}
          streamOverlay={null}
          streamLabel={previewStreamLabel}
          streamIcon={previewStreamIcon}
        />
      );
    }

    // Desktop & App visual tools share the same tool identifiers now.
    case 'p1_desktop_view':
    case 'p1_desktop_screenshot': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      const meta = (
        result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
      ) as Record<string, unknown> | undefined;
      const appId = resolveAppIdFromArgs(args as Record<string, unknown>);
      const appName = meta?.appName as string | undefined;
      const windowTitle = meta?.windowTitle as string | undefined;
      if (appId || appName || windowTitle) {
        return (
          <AppViewPreview
            appId={appId}
            appName={appName}
            reason={args.reason}
            screenshotUrl={screenshotUrl}
            windowTitle={windowTitle}
          />
        );
      }
      return (
        <DesktopViewPreview
          reason={args.reason}
          screenshotUrl={screenshotUrl}
          displayId={meta?.displayId as number | undefined}
        />
      );
    }

    case 'p1_desktop_click': {
      const meta =
        previewMeta ??
        ((result && typeof result === 'object'
          ? (result as Record<string, unknown>)._meta
          : undefined) as Record<string, unknown> | undefined);
      // For click tools, prefer beforeFrame to show WHERE the click happened
      const beforeFrame = meta?.beforeFrame as VisualFrame | undefined;
      const latestFrame = (meta?.latestFrame || meta?.frame) as VisualFrame | undefined;
      const frameForPreview: VisualFrame | null =
        previewFrame ?? beforeFrame ?? latestFrame ?? null;
      const frameSrc =
        frameForPreview && typeof frameForPreview.path === 'string'
          ? (resolveSessionAssetSrc([frameForPreview.path]) ?? frameForPreview.path)
          : undefined;
      const overlay = frameForPreview ? computeClickOverlay(argsRecord, frameForPreview) : null;
      const screenshotUrl = frameSrc ? undefined : extractScreenshotUrl(result, execution.metadata);
      const appId = resolveAppIdFromArgs(args as Record<string, unknown>);
      const appName = (meta?.appName as string | undefined) ?? previewStream?.appName ?? undefined;
      const streamLabel =
        previewStreamLabel ?? (meta?.windowTitle as string | undefined) ?? appName ?? undefined;
      const streamIcon = previewStreamIcon ?? (meta?.appIcon as string | undefined) ?? undefined;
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
            reason={args.reason}
            x={x}
            y={y}
            screenshotUrl={screenshotUrl}
            frameSrc={frameSrc ?? null}
            overlay={overlay ?? null}
            streamLabel={streamLabel}
            streamIcon={streamIcon}
          />
        );
      }
      return (
        <DesktopClickPreview
          reason={args.reason}
          x={x}
          y={y}
          clickType={clickType}
          screenshotUrl={screenshotUrl}
          frameSrc={frameSrc ?? null}
          overlay={overlay ?? null}
          streamLabel={streamLabel}
          streamIcon={streamIcon}
        />
      );
    }

    case 'p1_desktop_scroll': {
      const meta =
        previewMeta ??
        ((result && typeof result === 'object'
          ? (result as Record<string, unknown>)._meta
          : undefined) as Record<string, unknown> | undefined);
      // For scroll tools, prefer beforeFrame to show where scroll started
      const beforeFrame = meta?.beforeFrame as VisualFrame | undefined;
      const latestFrame = (meta?.latestFrame || meta?.frame) as VisualFrame | undefined;
      const frameForPreview = beforeFrame ?? latestFrame;
      const frameSrc = frameForPreview?.path
        ? (resolveSessionAssetSrc([frameForPreview.path]) ?? frameForPreview.path)
        : undefined;
      const screenshotUrl = frameSrc ?? extractScreenshotUrl(result, execution.metadata);
      const appId = resolveAppIdFromArgs(args as Record<string, unknown>);
      const appName = meta?.appName as string | undefined;
      const direction = args.direction as string | undefined;
      const amount = (args.amount as number | undefined) ?? (args.distance as number | undefined);
      if (appId || appName) {
        return (
          <AppScrollPreview
            appId={appId}
            appName={appName}
            reason={args.reason}
            direction={direction}
            amount={amount}
            screenshotUrl={screenshotUrl}
          />
        );
      }
      return (
        <DesktopScrollPreview
          reason={args.reason}
          direction={direction}
          amount={amount}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_desktop_type': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      const meta = (
        result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
      ) as Record<string, unknown> | undefined;
      const appId = resolveAppIdFromArgs(args as Record<string, unknown>);
      return (
        <AppTypePreview
          appId={appId}
          appName={meta?.appName as string | undefined}
          text={(args.text as string | undefined) || (args.value as string | undefined) || ''}
          reason={args.reason}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_desktop_drag': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      return (
        <DesktopDragPreview
          reason={args.reason}
          startX={args.start_x ?? args.startX ?? args.from_x ?? args.fromX}
          startY={args.start_y ?? args.startY ?? args.from_y ?? args.fromY}
          endX={args.end_x ?? args.endX ?? args.to_x ?? args.toX}
          endY={args.end_y ?? args.endY ?? args.to_y ?? args.toY}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_desktop_move_cursor':
      return (
        <DesktopClickPreview
          reason={args.reason}
          x={typeof args.x === 'number' ? args.x : 0}
          y={typeof args.y === 'number' ? args.y : 0}
          screenshotUrl={undefined}
        />
      );

    // Todo Tools - use blob-based approach where components handle their own typing
    case 'p1_system_add_todos':
      if (showResponse) {
        return (
          <AddTodosResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <AddTodosRequest args={args} />;

    case 'p1_system_view_todos':
      if (showResponse) {
        return (
          <ViewTodosResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ViewTodosRequest args={args} />;

    case 'p1_system_mark_todo_done':
      if (showResponse) {
        return (
          <MarkTodoDoneResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <MarkTodoDoneRequest args={args} />;

    case 'p1_system_wait':
      if (showResponse) {
        return (
          <WaitResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <WaitRequest args={args} />;

    // System - Finalize and Speak
    case 'p1_system_finalize_message':
      if (showResponse) {
        return (
          <FinalizeMessageResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <FinalizeMessageRequest args={args} />;

    case 'p1_system_speak':
      if (showResponse) {
        return (
          <SpeakResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <SpeakRequest args={args} />;

    // System - Execute Tools
    case 'p1_system_execute_tool':
      if (showResponse) {
        return (
          <ExecuteToolResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ExecuteToolRequest args={args} />;

    case 'p1_system_execute_tools':
      if (showResponse) {
        return (
          <ExecuteToolsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ExecuteToolsRequest args={args} />;

    case 'p1_system_list_tools':
      if (showResponse) {
        return (
          <ListToolsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ListToolsRequest args={args} />;

    case 'p1_system_list_tool_names':
      if (showResponse) {
        return (
          <ListToolNamesResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ListToolNamesRequest args={args} />;

    // System - Agents
    case 'p1_system_list_agents':
      if (showResponse) {
        return (
          <ListAgentsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ListAgentsRequest args={args} />;

    case 'p1_system_get_agent':
      if (showResponse) {
        return (
          <GetAgentResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <GetAgentRequest args={args} />;

    case 'p1_system_create_or_update_agent':
      if (showResponse) {
        return (
          <CreateOrUpdateAgentResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <CreateOrUpdateAgentRequest args={args} />;

    case 'p1_system_delete_agent':
      if (showResponse) {
        return (
          <DeleteAgentResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DeleteAgentRequest args={args} />;

    case 'p1_system_import_agent':
      if (showResponse) {
        return (
          <ImportAgentResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ImportAgentRequest args={args} />;

    case 'p1_system_preview_agent':
      if (showResponse) {
        return (
          <PreviewAgentResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <PreviewAgentRequest args={args} />;

    case 'p1_system_get_agent_versions':
      if (showResponse) {
        return (
          <GetAgentVersionsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <GetAgentVersionsRequest args={args} />;

    case 'p1_system_get_agent_version':
      if (showResponse) {
        return (
          <GetAgentVersionResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <GetAgentVersionRequest args={args} />;

    case 'p1_system_compare_agent_versions':
      if (showResponse) {
        return (
          <CompareAgentVersionsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <CompareAgentVersionsRequest args={args} />;

    // System - Update System
    case 'p1_system_update_system':
      if (showResponse) {
        return (
          <UpdateSystemResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <UpdateSystemRequest args={args} />;

    // System - Browser Profiles
    case 'p1_system_list_browser_profiles':
      if (showResponse) {
        return (
          <ListBrowserProfilesResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ListBrowserProfilesRequest args={args} />;

    case 'p1_system_get_browser_profile':
      if (showResponse) {
        return (
          <GetBrowserProfileResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <GetBrowserProfileRequest args={args} />;

    case 'p1_system_create_or_update_browser_profile':
      if (showResponse) {
        return (
          <CreateOrUpdateBrowserProfileResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <CreateOrUpdateBrowserProfileRequest args={args} />;

    case 'p1_system_delete_browser_profile':
      if (showResponse) {
        return (
          <DeleteBrowserProfileResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DeleteBrowserProfileRequest args={args} />;

    case 'p1_system_launch_browser_profile':
      if (showResponse) {
        return (
          <LaunchBrowserProfileResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <LaunchBrowserProfileRequest args={args} />;

    case 'p1_system_get_browser_profile_sessions':
      if (showResponse) {
        return (
          <GetBrowserProfileSessionsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <GetBrowserProfileSessionsRequest args={args} />;

    case 'p1_system_get_browser_profile_resources':
      if (showResponse) {
        return (
          <GetBrowserProfileResourcesResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <GetBrowserProfileResourcesRequest args={args} />;

    case 'p1_system_close_browser_profile_resources':
      if (showResponse) {
        return (
          <CloseBrowserProfileResourcesResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <CloseBrowserProfileResourcesRequest args={args} />;

    // System - Terminal Profiles
    case 'p1_system_list_terminal_profiles':
      if (showResponse) {
        return (
          <ListTerminalProfilesResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ListTerminalProfilesRequest args={args} />;

    case 'p1_system_get_terminal_profile':
      if (showResponse) {
        return (
          <GetTerminalProfileResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <GetTerminalProfileRequest args={args} />;

    case 'p1_system_create_or_update_terminal_profile':
      if (showResponse) {
        return (
          <CreateOrUpdateTerminalProfileResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <CreateOrUpdateTerminalProfileRequest args={args} />;

    case 'p1_system_delete_terminal_profile':
      if (showResponse) {
        return (
          <DeleteTerminalProfileResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DeleteTerminalProfileRequest args={args} />;

    case 'p1_system_launch_terminal_profile':
      if (showResponse) {
        return (
          <LaunchTerminalProfileResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <LaunchTerminalProfileRequest args={args} />;

    case 'p1_system_get_terminal_profile_sessions':
      if (showResponse) {
        return (
          <GetTerminalProfileSessionsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <GetTerminalProfileSessionsRequest args={args} />;

    case 'p1_system_get_terminal_profile_resources':
      if (showResponse) {
        return (
          <GetTerminalProfileResourcesResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <GetTerminalProfileResourcesRequest args={args} />;

    case 'p1_system_close_terminal_profile_resources':
      if (showResponse) {
        return (
          <CloseTerminalProfileResourcesResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <CloseTerminalProfileResourcesRequest args={args} />;

    // System - Desktop App Profiles
    case 'p1_system_list_desktop_app_profiles':
      if (showResponse) {
        return (
          <ListDesktopAppProfilesResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ListDesktopAppProfilesRequest args={args} />;

    case 'p1_system_get_desktop_app_profile':
      if (showResponse) {
        return (
          <GetDesktopAppProfileResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <GetDesktopAppProfileRequest args={args} />;

    case 'p1_system_create_or_update_desktop_app_profile':
      if (showResponse) {
        return (
          <CreateOrUpdateDesktopAppProfileResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <CreateOrUpdateDesktopAppProfileRequest args={args} />;

    case 'p1_system_delete_desktop_app_profile':
      if (showResponse) {
        return (
          <DeleteDesktopAppProfileResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DeleteDesktopAppProfileRequest args={args} />;

    case 'p1_system_get_desktop_app_profile_resources':
      if (showResponse) {
        return (
          <GetDesktopAppProfileResourcesResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <GetDesktopAppProfileResourcesRequest args={args} />;

    case 'p1_system_close_desktop_app_profile_resources':
      if (showResponse) {
        return (
          <CloseDesktopAppProfileResourcesResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <CloseDesktopAppProfileResourcesRequest args={args} />;

    // System - Session Management
    case 'p1_system_list_browser_sessions':
      if (showResponse) {
        return (
          <ListBrowserSessionsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ListBrowserSessionsRequest args={args} />;

    case 'p1_system_close_browser_session':
      if (showResponse) {
        return (
          <CloseBrowserSessionResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <CloseBrowserSessionRequest args={args} />;

    case 'p1_system_list_terminal_sessions':
      if (showResponse) {
        return (
          <ListTerminalSessionsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ListTerminalSessionsRequest args={args} />;

    case 'p1_system_close_terminal_session':
      if (showResponse) {
        return (
          <CloseTerminalSessionResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <CloseTerminalSessionRequest args={args} />;

    // System - Publishing
    case 'p1_system_create_api_key':
      if (showResponse) {
        return (
          <CreateApiKeyResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <CreateApiKeyRequest args={args} />;

    case 'p1_system_publish_public_chat':
      if (showResponse) {
        return (
          <PublishPublicChatResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <PublishPublicChatRequest args={args} />;

    case 'p1_system_unpublish_public_chat':
      if (showResponse) {
        return (
          <UnpublishPublicChatResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <UnpublishPublicChatRequest args={args} />;

    case 'p1_system_publish_local_agent':
      if (showResponse) {
        return (
          <PublishLocalAgentResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <PublishLocalAgentRequest args={args} />;

    case 'p1_system_unpublish_local_agent':
      if (showResponse) {
        return (
          <UnpublishLocalAgentResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <UnpublishLocalAgentRequest args={args} />;

    // System - Tools and Testing
    case 'p1_system_create_or_update_tool':
      if (showResponse) {
        return (
          <CreateOrUpdateToolResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <CreateOrUpdateToolRequest args={args} />;

    case 'p1_system_test_tool':
      if (showResponse) {
        return (
          <TestToolResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <TestToolRequest args={args} />;

    case 'p1_system_test_agent':
      if (showResponse) {
        return (
          <TestAgentResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <TestAgentRequest args={args} />;

    case 'p1_system_view_session':
      if (showResponse) {
        return (
          <ViewSessionResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ViewSessionRequest args={args} />;

    // System - MCP
    case 'p1_system_integrate_with_mcp':
      if (showResponse) {
        return (
          <IntegrateWithMcpResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <IntegrateWithMcpRequest args={args} />;

    case 'p1_system_search_mcp_servers':
      if (showResponse) {
        return (
          <SearchMcpServersResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <SearchMcpServersRequest args={args} />;

    // System - Evaluation
    case 'p1_system_get_evaluation':
      if (showResponse) {
        return (
          <GetEvaluationResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <GetEvaluationRequest args={args} />;

    case 'p1_system_clear_evaluation':
      if (showResponse) {
        return (
          <ClearEvaluationResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ClearEvaluationRequest args={args} />;

    // System - Tasks
    case 'p1_system_create_or_update_task':
      if (showResponse) {
        return (
          <CreateOrUpdateTaskResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <CreateOrUpdateTaskRequest args={args} />;

    case 'p1_system_list_tasks':
      if (showResponse) {
        return (
          <ListTasksResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ListTasksRequest args={args} />;

    case 'p1_system_view_task':
      if (showResponse) {
        return (
          <ViewTaskResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ViewTaskRequest args={args} />;

    case 'p1_system_delete_task':
      if (showResponse) {
        return (
          <DeleteTaskResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DeleteTaskRequest args={args} />;

    // Browser - Additional tools
    case 'p1_browser_navigate_with_network_logs':
      if (showResponse) {
        return (
          <BrowserNavigateWithNetworkLogsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <BrowserNavigateWithNetworkLogsRequest args={args} />;

    case 'p1_browser_list_tabs':
      if (showResponse) {
        return (
          <BrowserListTabsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <BrowserListTabsRequest args={args} />;

    case 'p1_browser_close_tab':
      if (showResponse) {
        return (
          <BrowserCloseTabResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <BrowserCloseTabRequest args={args} />;

    case 'p1_browser_switch_tab':
      if (showResponse) {
        return (
          <BrowserSwitchTabResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <BrowserSwitchTabRequest args={args} />;

    case 'p1_browser_list_browsers':
      if (showResponse) {
        return (
          <BrowserListBrowsersResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <BrowserListBrowsersRequest args={args} />;

    case 'p1_browser_view_logs':
      if (showResponse) {
        return (
          <BrowserViewLogsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <BrowserViewLogsRequest args={args} />;

    case 'p1_browser_open_electron':
      if (showResponse) {
        return (
          <BrowserOpenElectronResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <BrowserOpenElectronRequest args={args} />;

    case 'p1_browser_electron_logs':
      if (showResponse) {
        return (
          <BrowserElectronLogsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <BrowserElectronLogsRequest args={args} />;

    // App tools
    case 'p1_app_execute_applescript':
      if (showResponse) {
        return (
          <ExecuteApplescriptResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ExecuteApplescriptRequest args={args} />;

    case 'p1_app_reminders':
      if (showResponse) {
        return (
          <RemindersResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <RemindersRequest args={args} />;

    case 'p1_app_notes':
      if (showResponse) {
        return (
          <NotesResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <NotesRequest args={args} />;

    case 'p1_app_contacts':
      if (showResponse) {
        return (
          <ContactsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <ContactsRequest args={args} />;

    case 'p1_app_photos':
      if (showResponse) {
        return (
          <PhotosResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <PhotosRequest args={args} />;

    case 'p1_app_maps':
      if (showResponse) {
        return (
          <MapsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <MapsRequest args={args} />;

    case 'p1_app_make_call':
      if (showResponse) {
        return (
          <MakeCallResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <MakeCallRequest args={args} />;

    // Desktop - Additional tools
    case 'p1_desktop_close':
      if (showResponse) {
        return (
          <DesktopCloseResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DesktopCloseRequest args={args} />;

    case 'p1_desktop_focus_window':
      if (showResponse) {
        return (
          <DesktopFocusWindowResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DesktopFocusWindowRequest args={args} />;

    case 'p1_desktop_get_cursor_position':
      if (showResponse) {
        return (
          <DesktopGetCursorPositionResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DesktopGetCursorPositionRequest args={args} />;

    case 'p1_desktop_get_displays':
      if (showResponse) {
        return (
          <DesktopGetDisplaysResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DesktopGetDisplaysRequest args={args} />;

    case 'p1_desktop_list_open_applications':
      if (showResponse) {
        return (
          <DesktopListOpenApplicationsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DesktopListOpenApplicationsRequest args={args} />;

    case 'p1_desktop_menu_structure':
      if (showResponse) {
        return (
          <DesktopMenuStructureResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DesktopMenuStructureRequest args={args} />;

    case 'p1_desktop_select_menu':
      if (showResponse) {
        return (
          <DesktopSelectMenuResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DesktopSelectMenuRequest args={args} />;

    case 'p1_browser_select_file':
      if (showResponse) {
        return (
          <BrowserSelectFileResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <BrowserSelectFileRequest args={args} />;

    case 'p1_desktop_set_bounds':
      if (showResponse) {
        return (
          <DesktopSetBoundsResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DesktopSetBoundsRequest args={args} />;

    case 'p1_desktop_start_recording':
      if (showResponse) {
        return (
          <DesktopStartRecordingResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DesktopStartRecordingRequest args={args} />;

    case 'p1_desktop_stop_recording':
      if (showResponse) {
        return (
          <DesktopStopRecordingResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <DesktopStopRecordingRequest args={args} />;

    // File - Additional tools
    case 'p1_file_image_analyze':
      if (showResponse) {
        return (
          <FileImageAnalyzeResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <FileImageAnalyzeRequest args={args} />;

    case 'p1_file_annotate':
      if (showResponse) {
        return (
          <FileAnnotateResponse
            args={args}
            result={result}
            isError={execution.isError}
            _meta={previewMeta}
          />
        );
      }
      return <FileAnnotateRequest args={args} />;

    default:
      return null;
  }
}

export const FormattedToolRequestAndResponse = memo(FormattedToolRequestAndResponseComponent);
FormattedToolRequestAndResponse.displayName = 'FormattedToolRequestAndResponse';
