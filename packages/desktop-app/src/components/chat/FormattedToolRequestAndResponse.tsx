import { memo, useMemo } from 'react';

import { ToolExecutionRecord, ToolId } from '@aglit-ai/types';
import { Square } from 'lucide-react';

import { resolveSessionAssetSrc } from '../../utils/sessionAssetUtils';
import {
  AppClickPreview,
  AppScrollPreview,
  AppTypePreview,
  AppViewPreview,
  BrowserClickPreview,
  BrowserJavaScriptPreview,
  BrowserNavigatePreview,
  BrowserScrollPreview,
  BrowserSnapshotPreview,
  BrowserTypePreview,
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
  resolveToolId,
} from './tool-previews';

interface FormattedToolRequestAndResponseProps {
  execution: ToolExecutionRecord;
  showResponse?: boolean;
}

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
  'p1_browser_click',
  'p1_browser_type',
  'p1_browser_scroll',
  'p1_browser_execute_javascript',
  'p1_browser_snapshot',
  'p1_browser_view',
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
  const toolId = resolveToolId(execution);
  return TOOLS_WITH_FORMATTED_VIEW.has(toolId);
};

function FormattedToolRequestAndResponseComponent({
  execution,
  showResponse = true,
}: FormattedToolRequestAndResponseProps): React.ReactElement | null {
  const toolId = resolveToolId(execution) as ToolId;
  const args = execution.arguments || {};
  const result = execution.result;

  const filePath = args.file_path || args.filePath || args.path || args.file;
  const content = args.content || args.text || args.data;
  const oldContent = args.old_content || args.oldContent || args.old_string || args.oldString;
  const newContent =
    args.new_content || args.newContent || args.new_string || args.newString || content;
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

  const diff = args.diff || args.patch || resultMeta?.diffText;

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
        <FileUpdatePreview
          filePath={filePath}
          oldContent={oldContent}
          newContent={newContent}
          diff={typeof diff === 'string' ? diff : undefined}
          language={language}
        />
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
      return (
        <TerminalCommandPreview
          command={
            args.command || args.text || args.input || args.text_to_be_typed || args.textToBeTyped
          }
          terminalId={args.terminal_id || args.terminalId}
          output={meta?.output as string | undefined}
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
          terminalId={
            args.terminal_id || args.terminalId || (meta?.terminalId as string | undefined)
          }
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
          {(args.terminal_id || args.terminalId) && (
            <div className="rounded-lg border border-slate-700/60 bg-slate-900/60 px-4 py-3">
              <div className="flex items-center gap-2 text-sm">
                <span className="text-slate-500">Terminal:</span>
                <code className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 font-mono text-xs">
                  {args.terminal_id || args.terminalId}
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

    case 'p1_browser_click': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      return (
        <BrowserClickPreview
          reason={args.reason}
          x={args.x}
          y={args.y}
          selector={args.selector || args.element}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_browser_type': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      return (
        <BrowserTypePreview
          text={args.text || args.value || ''}
          reason={args.reason}
          selector={args.selector || args.element}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_browser_scroll': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      return (
        <BrowserScrollPreview
          reason={args.reason}
          direction={args.direction}
          amount={args.amount || args.distance}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_browser_execute_javascript': {
      const meta = (
        result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
      ) as Record<string, unknown> | undefined;
      return (
        <BrowserJavaScriptPreview
          code={args.script || args.code || ''}
          reason={args.reason}
          result={meta?.result as string | undefined}
          error={meta?.error as string | undefined}
        />
      );
    }

    case 'p1_browser_snapshot':
    case 'p1_browser_view': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      const meta = (
        result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
      ) as Record<string, unknown> | undefined;
      return (
        <BrowserSnapshotPreview
          reason={args.reason}
          url={meta?.url as string | undefined}
          title={meta?.title as string | undefined}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    // Desktop Tools
    case 'p1_desktop_view': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      const meta = (
        result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
      ) as Record<string, unknown> | undefined;
      return (
        <DesktopViewPreview
          reason={args.reason}
          screenshotUrl={screenshotUrl}
          displayId={meta?.displayId as number | undefined}
        />
      );
    }

    case 'p1_desktop_click': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      return (
        <DesktopClickPreview
          reason={args.reason}
          x={args.x ?? 0}
          y={args.y ?? 0}
          clickType={args.click_type || args.clickType || args.button}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_desktop_scroll': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      return (
        <DesktopScrollPreview
          reason={args.reason}
          direction={args.direction}
          amount={args.amount || args.distance}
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
          x={args.x ?? 0}
          y={args.y ?? 0}
          screenshotUrl={undefined}
        />
      );

    // App Tools
    case 'p1_desktop_view':
    case 'p1_desktop_screenshot': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      const meta = (
        result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
      ) as Record<string, unknown> | undefined;
      return (
        <AppViewPreview
          bundleId={args.bundle_id || args.bundleId || args.app || ''}
          appName={meta?.appName as string | undefined}
          reason={args.reason}
          screenshotUrl={screenshotUrl}
          windowTitle={meta?.windowTitle as string | undefined}
        />
      );
    }

    case 'p1_desktop_click': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      const meta = (
        result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
      ) as Record<string, unknown> | undefined;
      return (
        <AppClickPreview
          bundleId={args.bundle_id || args.bundleId}
          appName={meta?.appName as string | undefined}
          reason={args.reason}
          x={args.x}
          y={args.y}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_desktop_type': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      const meta = (
        result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
      ) as Record<string, unknown> | undefined;
      return (
        <AppTypePreview
          bundleId={args.bundle_id || args.bundleId}
          appName={meta?.appName as string | undefined}
          text={args.text || args.value || ''}
          reason={args.reason}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    case 'p1_desktop_scroll': {
      const screenshotUrl = extractScreenshotUrl(result, execution.metadata);
      const meta = (
        result && typeof result === 'object' ? (result as Record<string, unknown>)._meta : undefined
      ) as Record<string, unknown> | undefined;
      return (
        <AppScrollPreview
          bundleId={args.bundle_id || args.bundleId}
          appName={meta?.appName as string | undefined}
          reason={args.reason}
          direction={args.direction}
          amount={args.amount || args.distance}
          screenshotUrl={screenshotUrl}
        />
      );
    }

    default:
      return null;
  }
}

export const FormattedToolRequestAndResponse = memo(FormattedToolRequestAndResponseComponent);
FormattedToolRequestAndResponse.displayName = 'FormattedToolRequestAndResponse';
