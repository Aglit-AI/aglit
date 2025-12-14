import { memo, useMemo } from 'react';

import {
  LiveStream,
  ToolExecutionRecord,
  ToolId,
  VisualFrame,
  deriveStreamTitle,
} from '@aglit-ai/types';
import { Square } from 'lucide-react';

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
  BrowserNavigatePreview,
  DesktopClickPreview,
  DesktopDragPreview,
  DesktopScrollPreview,
  DesktopViewPreview,
  FileDeletePreview,
  FileUpdatePreview,
  FileViewPreview,
  FileWritePreview,
  TerminalCommandPreview,
  TerminalOpenPreview,
  TerminalSnapshotPreview,
  getLanguageFromPath,
} from './tool-previews';
import { normalizeToolIdentifier } from './toolIdentifiers';
import { resolveToolPreviewFrame, computeClickOverlay } from './utils/toolPreview';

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

const TOOLS_WITH_FORMATTED_VIEW = new Set<string>([
  'p1_file_write',
  'p1_file_update',
  'p1_file_delete',
  'p1_file_view',
  'p1_terminal_open_terminal',
  'p1_terminal_type',
  'p1_terminal_view_terminal',
  'p1_terminal_close_terminal',
  'p1_browser_navigate',
  'p1_browser_open_tab',
  'p1_browser_execute_javascript',
  'p1_browser_download_file',
  'p1_browser_check_download_progress',
  'p1_desktop_open',
  'p1_desktop_view',
  'p1_desktop_click',
  'p1_desktop_scroll',
  'p1_desktop_drag',
  'p1_desktop_move_cursor',
  'p1_desktop_view',
  'p1_desktop_screenshot',
  'p1_desktop_click',
  'p1_desktop_type',
  'p1_desktop_scroll',
]);

export const hasFormattedView = (execution: ToolExecutionRecord): boolean => {
  return TOOLS_WITH_FORMATTED_VIEW.has(execution.toolName);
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
    const resolved =
      (execution.metadata as Record<string, unknown> | undefined)?.resolvedToolId;
    const rawId =
      typeof resolved === 'string' && resolved.trim().length > 0 ? resolved : execution.toolName;
    return normalizeToolIdentifier(rawId);
  }, [execution.metadata, execution.toolName]);
  const previewMeta = useMemo(() => {
    const meta = (execution as Record<string, unknown>)._meta;
    return meta && typeof meta === 'object' ? (meta as Record<string, any>) : undefined;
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
  const previewStreamLabel = hideStreamPreview ? null : (previewStream
    ? deriveStreamTitle(previewStream.appName, previewStream.windowName)
    : previewResolution?.metadataLabel ?? null);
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

    // Terminal Tools
    case 'p1_terminal_open_terminal':
      return (
        <TerminalOpenPreview
          reason={args.reason}
          workingDirectory={args.cwd || args.working_directory || args.workingDirectory}
          shell={args.shell}
        />
      );

    case 'p1_terminal_type': {
      const meta = (
        result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
      ) as Record<string, unknown> | undefined;
      const terminal = meta?.terminal as Record<string, unknown> | undefined;
      // Output can come from meta.output or meta.terminal.lastOutputPreview
      const output =
        (meta?.output as string | undefined) || (terminal?.lastOutputPreview as string | undefined);
      return (
        <TerminalCommandPreview
          command={
            args.command || args.text || args.input || args.text_to_be_typed || args.textToBeTyped
          }
          windowId={args.windowId || args.windowId}
          output={output}
        />
      );
    }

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
      return (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-rose-300">
            <Square size={16} />
            <span className="font-medium">Close Terminal</span>
          </div>
          {args.reason && <div className="text-sm text-slate-400 italic">{args.reason}</div>}
          {(args.windowId || args.windowId) && (
            <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3">
              <div className="flex items-center gap-2 text-sm">
                <span className="text-slate-500">Terminal:</span>
                <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
                  {args.windowId || args.windowId}
                </code>
              </div>
            </div>
          )}
        </div>
      );

    // Browser Tools
    case 'p1_browser_navigate':
    case 'p1_browser_open_tab': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      const meta = (
        result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
      ) as Record<string, unknown> | undefined;
      return (
        <BrowserNavigatePreview
          url={args.url || ''}
          reason={args.reason}
          title={meta?.title as string | undefined}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_browser_execute_javascript': {
      if (showResponse) {
        // Response tab: show only stdout/stderr from the execution
        let stdout: string | null = null;
        let stderr: string | null = null;

        if (result && typeof result === 'object') {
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
        (args.reason as string | undefined) ||
        (args.x_aglit_ai_tool_reason as string | undefined);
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
      const meta = (resultRecord?._meta as Record<string, unknown> | undefined) ??
        (execution.metadata as Record<string, unknown> | undefined);
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      const frameSrc =
        previewFrame && typeof previewFrame.path === 'string'
          ? resolveSessionAssetSrc([previewFrame.path]) ?? previewFrame.path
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
      const meta = (
        result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
      ) as Record<string, unknown> | undefined;
      const latestFrame = (meta?.latestFrame || meta?.frame) as VisualFrame | undefined;
      const frameForPreview: VisualFrame | null = previewFrame ?? latestFrame ?? null;
      const frameSrc =
        frameForPreview && typeof frameForPreview.path === 'string'
          ? resolveSessionAssetSrc([frameForPreview.path]) ?? frameForPreview.path
          : undefined;
      const overlay = frameForPreview ? computeClickOverlay(argsRecord, frameForPreview) : null;
      const screenshotUrl = frameSrc ? undefined : extractScreenshotUrl(result, execution.metadata);
      const appId = resolveAppIdFromArgs(args as Record<string, unknown>);
      const appName = (meta?.appName as string | undefined) ?? previewStream?.appName ?? undefined;
      const streamLabel =
        previewStreamLabel ??
        (meta?.windowTitle as string | undefined) ??
        appName ??
        undefined;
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
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      const meta = (
        result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
      ) as Record<string, unknown> | undefined;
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

    default:
      return null;
  }
}

export const FormattedToolRequestAndResponse = memo(FormattedToolRequestAndResponseComponent);
FormattedToolRequestAndResponse.displayName = 'FormattedToolRequestAndResponse';
