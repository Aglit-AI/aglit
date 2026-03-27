/**
 * Desktop tool response components - macOS desktop automation
 */
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import {
  AppWindow,
  ArrowDownUp,
  Camera,
  CheckCircle2,
  Crosshair,
  Focus,
  Layout,
  List,
  Menu,
  Monitor,
  MousePointer,
  Move,
  Move3D,
  Square,
  Type,
  Video,
  VideoOff,
  XCircle,
} from 'lucide-react';

import { resolveSessionAssetSrc } from '../../../../../utils/sessionAssetUtils';
import { SecureImage } from '../../../../shared/SecureMedia';
import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

interface CapturedFrame {
  path?: string;
  timestamp?: number;
  streamId?: string;
}

const normalizeMenuPath = (value: unknown): string[] => {
  if (Array.isArray(value)) {
    return value.map(entry => (typeof entry === 'string' ? entry.trim() : '')).filter(Boolean);
  }
  if (typeof value === 'string') {
    return value
      .split('>')
      .map(entry => entry.trim())
      .filter(Boolean);
  }
  return [];
};

// Helper to get frame from meta (prefer beforeFrame for action tools)
function getFramePath(meta?: Record<string, unknown>, preferBefore = false): string | null {
  if (!meta) return null;
  const beforeFrame = meta.beforeFrame as CapturedFrame | undefined;
  const afterFrame = meta.afterFrame as CapturedFrame | undefined;
  const latestFrame = meta.latestFrame as CapturedFrame | undefined;
  if (preferBefore && beforeFrame?.path) return beforeFrame.path;
  return afterFrame?.path || latestFrame?.path || beforeFrame?.path || null;
}

// p1_desktop_view
export const DesktopViewResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const framePath = getFramePath(_meta);
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <Monitor size={12} />}
        <span className="font-medium text-xs">{t('toolResponse.desktopView')}</span>
      </div>
      {frameUrl && (
        <div className="rounded overflow-hidden border border-slate-700/60">
          <SecureImage
            src={frameUrl}
            alt={t('toolResponse.desktopView')}
            className="w-full h-auto max-h-[150px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
DesktopViewResponse.displayName = 'DesktopViewResponse';

// Helper to compute click overlay position from args and frame metadata
function computeClickOverlayFromMeta(
  args: Record<string, unknown>,
  meta?: Record<string, unknown>
): { xPercent: number; yPercent: number } | null {
  const x = args.x as number | undefined;
  const y = args.y as number | undefined;
  if (x === undefined || y === undefined) return null;

  // Try to get frame dimensions from meta
  const beforeFrame = meta?.beforeFrame as
    | {
        captureWidth?: number;
        captureHeight?: number;
        displayBounds?: { width?: number; height?: number };
      }
    | undefined;
  const latestFrame = meta?.latestFrame as
    | {
        captureWidth?: number;
        captureHeight?: number;
        displayBounds?: { width?: number; height?: number };
      }
    | undefined;
  const frame = beforeFrame || latestFrame;

  const width = frame?.captureWidth || frame?.displayBounds?.width;
  const height = frame?.captureHeight || frame?.displayBounds?.height;

  if (!width || !height) return null;

  const xPercent = Math.min(Math.max(x / width, 0), 1);
  const yPercent = Math.min(Math.max(y / height, 0), 1);

  return { xPercent, yPercent };
}

// p1_desktop_click
export const DesktopClickResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const x = args.x as number | undefined;
  const y = args.y as number | undefined;
  const framePath = getFramePath(_meta, true); // prefer beforeFrame to show where clicked
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  const overlay = computeClickOverlayFromMeta(args, _meta);
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <MousePointer size={12} />}
        <span className="font-medium text-xs">
          {x !== undefined && y !== undefined
            ? t('toolResponse.clickedAt', { x, y })
            : t('toolResponse.clicked')}
        </span>
      </div>
      {frameUrl && (
        <div className="rounded overflow-hidden border border-slate-700/60 relative">
          <SecureImage
            src={frameUrl}
            alt={t('toolResponse.clickLocation')}
            className="w-full h-auto max-h-[150px] object-contain bg-slate-900"
          />
          {overlay && (
            <div
              className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
              style={{
                left: `${overlay.xPercent * 100}%`,
                top: `${overlay.yPercent * 100}%`,
              }}
            >
              <span className="block h-4 w-4 rounded-full border-2 border-rose-500/90 bg-rose-500/40 shadow-[0_0_10px_rgba(244,63,94,0.7)]" />
              <span className="pointer-events-none absolute inset-0 -m-1 animate-ping rounded-full border border-rose-400/50" />
            </div>
          )}
        </div>
      )}
    </div>
  );
});
DesktopClickResponse.displayName = 'DesktopClickResponse';

// p1_desktop_type
export const DesktopTypeResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const text = args.text as string | undefined;
  const framePath = getFramePath(_meta);
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-1.5">
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-slate-300'}`}>
        {isError ? <XCircle size={12} /> : <Type size={12} />}
        <span className="font-medium text-xs">{t('toolResponse.typed')}</span>
      </div>
      {text && (
        <div className="text-[10px] text-violet-300 italic">
          "{text.slice(0, 50)}
          {text.length > 50 ? '...' : ''}"
        </div>
      )}
      {frameUrl && (
        <div className="rounded overflow-hidden border border-slate-700/60">
          <SecureImage
            src={frameUrl}
            alt={t('toolResponse.typingResult')}
            className="w-full h-auto max-h-[150px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
DesktopTypeResponse.displayName = 'DesktopTypeResponse';

// p1_desktop_scroll
export const DesktopScrollResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const direction = args.direction as string | undefined;
  const framePath = getFramePath(_meta, true); // prefer beforeFrame to show scroll start
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <ArrowDownUp size={12} />}
        <span className="font-medium text-xs">
          {direction
            ? t('toolResponse.scrolledDirection', { direction })
            : t('toolResponse.scrolled')}
        </span>
      </div>
      {frameUrl && (
        <div className="rounded overflow-hidden border border-slate-700/60">
          <SecureImage
            src={frameUrl}
            alt={t('toolResponse.scrollLocation')}
            className="w-full h-auto max-h-[150px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
DesktopScrollResponse.displayName = 'DesktopScrollResponse';

// p1_desktop_open
export const DesktopOpenResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const framePath = getFramePath(_meta);
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <AppWindow size={12} />}
        <span className="font-medium text-xs">
          {isError
            ? t('toolResponse.failedToOpen', { app: appId || t('toolResponse.app') })
            : t('toolResponse.opened', { app: appId || t('toolResponse.app') })}
        </span>
      </div>
      {frameUrl && (
        <div className="rounded overflow-hidden border border-slate-700/60">
          <SecureImage
            src={frameUrl}
            alt={t('toolResponse.appOpened')}
            className="w-full h-auto max-h-[150px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
DesktopOpenResponse.displayName = 'DesktopOpenResponse';

// p1_desktop_close
export const DesktopCloseResponse = memo(({ args, isError }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <CheckCircle2 size={12} />}
        <span className="font-medium text-xs">
          {isError
            ? t('toolResponse.failedToClose', { app: appId || t('toolResponse.app') })
            : t('toolResponse.closed', { app: appId || t('toolResponse.app') })}
        </span>
      </div>
    </div>
  );
});
DesktopCloseResponse.displayName = 'DesktopCloseResponse';

// p1_desktop action=screenshot
export const DesktopScreenshotResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const framePath = getFramePath(_meta);
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <Camera size={12} />}
        <span className="font-medium text-xs">
          {isError ? t('toolResponse.screenshotFailed') : t('toolResponse.screenshotCaptured')}
        </span>
      </div>
      {frameUrl && (
        <div className="rounded overflow-hidden border border-slate-700/60">
          <SecureImage
            src={frameUrl}
            alt={t('toolResponse.screenshot')}
            className="w-full h-auto max-h-[150px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
DesktopScreenshotResponse.displayName = 'DesktopScreenshotResponse';

// p1_desktop_drag
export const DesktopDragResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const startX = (args.startX || args.start_x) as number | undefined;
  const startY = (args.startY || args.start_y) as number | undefined;
  const endX = (args.endX || args.end_x) as number | undefined;
  const endY = (args.endY || args.end_y) as number | undefined;
  const framePath = getFramePath(_meta);
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <Move size={12} />}
        <span className="font-medium text-xs">
          {t('toolResponse.dragged', { startX, startY, endX, endY })}
        </span>
      </div>
      {frameUrl && (
        <div className="rounded overflow-hidden border border-slate-700/60">
          <SecureImage
            src={frameUrl}
            alt={t('toolResponse.dragResult')}
            className="w-full h-auto max-h-[150px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
DesktopDragResponse.displayName = 'DesktopDragResponse';

// p1_desktop_focus_window
export const DesktopFocusWindowResponse = memo(({ args, isError }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <Focus size={12} />}
        <span className="font-medium text-xs">
          {isError
            ? t('toolResponse.failedToFocus', { target: appId || t('toolResponse.window') })
            : t('toolResponse.focused', { target: appId || t('toolResponse.window') })}
        </span>
      </div>
    </div>
  );
});
DesktopFocusWindowResponse.displayName = 'DesktopFocusWindowResponse';

// p1_desktop_get_cursor_position
export const DesktopGetCursorPositionResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{ x?: number; y?: number }>(_meta?.result, _meta);
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <Crosshair size={12} />}
        <span className="font-medium text-xs">{t('toolResponse.cursorPosition')}</span>
      </div>
      {result?.x !== undefined && result?.y !== undefined && (
        <div className="text-[10px] text-slate-400">
          ({result.x}, {result.y})
        </div>
      )}
    </div>
  );
});
DesktopGetCursorPositionResponse.displayName = 'DesktopGetCursorPositionResponse';

// p1_desktop_move_cursor
export const DesktopMoveCursorResponse = memo(({ args, isError }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const x = args.x as number | undefined;
  const y = args.y as number | undefined;
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <Move3D size={12} />}
        <span className="font-medium text-xs">
          {x !== undefined && y !== undefined
            ? t('toolResponse.cursorMovedTo', { x, y })
            : t('toolResponse.cursorMoved')}
        </span>
      </div>
    </div>
  );
});
DesktopMoveCursorResponse.displayName = 'DesktopMoveCursorResponse';

// p1_desktop_get_displays
export const DesktopGetDisplaysResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{ displays?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.displays) ? result.displays.length : 0;
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <Layout size={12} />}
        <span className="font-medium text-xs">{t('toolResponse.displayCount', { count })}</span>
      </div>
    </div>
  );
});
DesktopGetDisplaysResponse.displayName = 'DesktopGetDisplaysResponse';

// p1_desktop action=list_apps
export const DesktopListOpenApplicationsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{ applications?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.applications) ? result.applications.length : 0;
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <List size={12} />}
        <span className="font-medium text-xs">{t('toolResponse.openAppCount', { count })}</span>
      </div>
    </div>
  );
});
DesktopListOpenApplicationsResponse.displayName = 'DesktopListOpenApplicationsResponse';

// p1_desktop_menu_structure
export const DesktopMenuStructureResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const result = extractTypedOutput<{ menus?: unknown[] }>(_meta?.result, _meta);
  const menuCount = Array.isArray(result?.menus) ? result.menus.length : 0;
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <Menu size={12} />}
        <span className="font-medium text-xs">
          {appId
            ? t('toolResponse.menuStructureFor', { app: appId })
            : t('toolResponse.menuStructure')}
        </span>
      </div>
      {menuCount > 0 && (
        <div className="text-[10px] text-slate-500">
          {t('toolResponse.menuItemCount', { count: menuCount })}
        </div>
      )}
    </div>
  );
});
DesktopMenuStructureResponse.displayName = 'DesktopMenuStructureResponse';

// p1_desktop_select_menu
export const DesktopSelectMenuResponse = memo(({ args, isError }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const menuPath = normalizeMenuPath(args.menuPath);
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <Menu size={12} />}
        <span className="font-medium text-xs">{t('toolResponse.menuSelected')}</span>
      </div>
      {menuPath.length > 0 && (
        <div className="text-[10px] text-slate-400">{menuPath.join(' → ')}</div>
      )}
    </div>
  );
});
DesktopSelectMenuResponse.displayName = 'DesktopSelectMenuResponse';

// p1_desktop_set_bounds
export const DesktopSetBoundsResponse = memo(({ args, isError }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <Square size={12} />}
        <span className="font-medium text-xs">
          {isError
            ? appId
              ? t('toolResponse.windowBoundsFailedFor', { app: appId })
              : t('toolResponse.windowBoundsFailed')
            : appId
              ? t('toolResponse.windowBoundsSetFor', { app: appId })
              : t('toolResponse.windowBoundsSet')}
        </span>
      </div>
    </div>
  );
});
DesktopSetBoundsResponse.displayName = 'DesktopSetBoundsResponse';

// p1_desktop_start_recording
export const DesktopStartRecordingResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const sessionId = _meta?.sessionId as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-rose-400'}`}>
        {isError ? <XCircle size={12} /> : <Video size={12} />}
        <span className="font-medium text-xs">
          {isError ? t('toolResponse.recordingFailed') : t('toolResponse.recordingStarted')}
        </span>
      </div>
      {sessionId && (
        <div className="text-[10px] text-slate-500">
          {t('toolResponse.session')}: {sessionId}
        </div>
      )}
    </div>
  );
});
DesktopStartRecordingResponse.displayName = 'DesktopStartRecordingResponse';

// p1_desktop_stop_recording
export const DesktopStopRecordingResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const filePath = _meta?.filePath as string | undefined;
  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}
      >
        {isError ? <XCircle size={12} /> : <VideoOff size={12} />}
        <span className="font-medium text-xs">
          {isError ? t('toolResponse.stopRecordingFailed') : t('toolResponse.recordingStopped')}
        </span>
      </div>
      {filePath && <div className="text-[10px] text-slate-400 break-all">{filePath}</div>}
    </div>
  );
});
DesktopStopRecordingResponse.displayName = 'DesktopStopRecordingResponse';

// Helper to format app/window objects for display
function formatAppObject(app: Record<string, unknown> | undefined): string | undefined {
  if (!app) return undefined;
  // Try common fields: name, bundleId, title, windowTitle
  const name = app.name ?? app.appName ?? app.title ?? app.windowTitle;
  const bundleId = app.bundleId ?? app.appId;
  if (typeof name === 'string' && name) {
    return bundleId ? `${name} (${bundleId})` : name;
  }
  if (typeof bundleId === 'string' && bundleId) {
    return bundleId;
  }
  // Fall back to JSON for unrecognized structure
  try {
    return JSON.stringify(app);
  } catch {
    return undefined;
  }
}

// Helper to format array of apps/windows for display
function formatAppsArray(apps: unknown[] | undefined): string | undefined {
  if (!Array.isArray(apps) || apps.length === 0) return undefined;
  const formatted = apps
    .slice(0, 5) // Show max 5 items
    .map(app => {
      if (!app || typeof app !== 'object') return String(app);
      const record = app as Record<string, unknown>;
      const name = record.name ?? record.appName ?? record.title ?? record.windowTitle;
      if (typeof name === 'string' && name) return name;
      const bundleId = record.bundleId ?? record.appId;
      if (typeof bundleId === 'string' && bundleId) return bundleId;
      return null;
    })
    .filter(Boolean);
  if (formatted.length === 0) return undefined;
  const suffix = apps.length > 5 ? ` (+${apps.length - 5} more)` : '';
  return formatted.join(', ') + suffix;
}

// p1_desktop (action=open/close/focus/list) - legacy app actions
export const DesktopAppResponse = memo((props: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = props.args.action as string | undefined;
  if (action === 'open') {
    return <DesktopOpenResponse {...props} />;
  }
  if (action === 'close') {
    return <DesktopCloseResponse {...props} />;
  }
  if (action === 'focus') {
    return <DesktopFocusWindowResponse {...props} />;
  }
  if (action === 'list') {
    return <DesktopListOpenApplicationsResponse {...props} />;
  }
  const result = extractTypedOutput<{
    success?: boolean;
    operation?: string;
    app?: Record<string, unknown>;
    apps?: unknown[];
    count?: number;
    focusedWindowId?: number;
  }>(props._meta?.result, props._meta);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <AppWindow size={12} />
        <span className="font-medium text-xs">{t('toolResponse.desktopApp')}</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: result?.success },
          { label: t('toolResponse.labels.operation'), value: result?.operation },
          { label: t('toolResponse.labels.app'), value: formatAppObject(result?.app) },
          { label: t('toolResponse.labels.apps'), value: formatAppsArray(result?.apps) },
          { label: t('toolResponse.labels.count'), value: result?.count },
          { label: t('toolResponse.labels.focused'), value: result?.focusedWindowId },
        ]}
      />
    </div>
  );
});
DesktopAppResponse.displayName = 'DesktopAppResponse';

// Helper to format window object for display
function formatWindowObject(window: Record<string, unknown> | undefined): string | undefined {
  if (!window) return undefined;
  const title = window.title ?? window.windowTitle ?? window.name;
  const id = window.windowId ?? window.id;
  if (typeof title === 'string' && title) {
    return id !== undefined ? `${title} (#${id})` : title;
  }
  if (id !== undefined) {
    return `Window #${id}`;
  }
  try {
    return JSON.stringify(window);
  } catch {
    return undefined;
  }
}

// Helper to format windows array for display
function formatWindowsArray(windows: unknown[] | undefined): string | undefined {
  if (!Array.isArray(windows) || windows.length === 0) return undefined;
  const formatted = windows
    .slice(0, 5)
    .map(win => {
      if (!win || typeof win !== 'object') return String(win);
      const record = win as Record<string, unknown>;
      const title = record.title ?? record.windowTitle ?? record.name;
      if (typeof title === 'string' && title) return title;
      const id = record.windowId ?? record.id;
      if (id !== undefined) return `#${id}`;
      return null;
    })
    .filter(Boolean);
  if (formatted.length === 0) return undefined;
  const suffix = windows.length > 5 ? ` (+${windows.length - 5} more)` : '';
  return formatted.join(', ') + suffix;
}

// Helper to format bounds object for display
function formatBoundsObject(bounds: Record<string, unknown> | undefined): string | undefined {
  if (!bounds) return undefined;
  const x = bounds.x;
  const y = bounds.y;
  const width = bounds.width;
  const height = bounds.height;
  if (typeof width === 'number' && typeof height === 'number') {
    if (typeof x === 'number' && typeof y === 'number') {
      return `${width}×${height} at (${x}, ${y})`;
    }
    return `${width}×${height}`;
  }
  return undefined;
}

// p1_desktop (action=view/screenshot/update_bounds/close/get_menu/select_menu/etc) - window actions
export const DesktopWindowResponse = memo((props: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = props.args.action as string | undefined;
  if (action === 'list_apps') {
    return <DesktopListOpenApplicationsResponse {...props} />;
  }
  if (action === 'view') {
    return <DesktopViewResponse {...props} />;
  }
  if (action === 'screenshot') {
    return <DesktopScreenshotResponse {...props} />;
  }
  if (action === 'update_bounds') {
    return <DesktopSetBoundsResponse {...props} />;
  }
  if (action === 'close') {
    return <DesktopCloseResponse {...props} />;
  }
  if (action === 'get_menu') {
    return <DesktopMenuStructureResponse {...props} />;
  }
  if (action === 'select_menu') {
    return <DesktopSelectMenuResponse {...props} />;
  }
  if (action === 'get_displays') {
    return <DesktopGetDisplaysResponse {...props} />;
  }
  if (action === 'start_recording') {
    return <DesktopStartRecordingResponse {...props} />;
  }
  if (action === 'stop_recording') {
    return <DesktopStopRecordingResponse {...props} />;
  }
  const result = extractTypedOutput<{
    success?: boolean;
    operation?: string;
    windows?: unknown[];
    window?: Record<string, unknown>;
    screenshotPath?: string;
    bounds?: Record<string, unknown>;
    menus?: unknown[];
    displays?: unknown[];
    primaryDisplay?: number;
    recordingId?: string;
    filePath?: string;
    duration?: number;
  }>(props._meta?.result, props._meta);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <Layout size={12} />
        <span className="font-medium text-xs">{t('toolResponse.desktopWindow')}</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: result?.success },
          { label: t('toolResponse.labels.operation'), value: result?.operation },
          { label: t('toolResponse.labels.windows'), value: formatWindowsArray(result?.windows) },
          { label: t('toolResponse.labels.window'), value: formatWindowObject(result?.window) },
          { label: t('toolResponse.labels.screenshot'), value: result?.screenshotPath, mono: true },
          { label: t('toolResponse.labels.bounds'), value: formatBoundsObject(result?.bounds) },
          {
            label: t('toolResponse.labels.menus'),
            value: Array.isArray(result?.menus) ? `${result?.menus.length} items` : undefined,
          },
          {
            label: t('toolResponse.labels.displays'),
            value: Array.isArray(result?.displays)
              ? `${result?.displays.length} displays`
              : undefined,
          },
          { label: t('toolResponse.labels.primary'), value: result?.primaryDisplay },
          { label: t('toolResponse.labels.recording'), value: result?.recordingId, mono: true },
          { label: t('toolResponse.labels.file'), value: result?.filePath, mono: true },
          { label: t('toolResponse.labels.duration'), value: result?.duration },
        ]}
      />
    </div>
  );
});
DesktopWindowResponse.displayName = 'DesktopWindowResponse';

// p1_desktop (action=click/type/scroll/drag/move_cursor/etc) - input actions
export const DesktopInputResponse = memo((props: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = props.args.action as string | undefined;
  if (action === 'click') {
    return <DesktopClickResponse {...props} />;
  }
  if (action === 'type') {
    return <DesktopTypeResponse {...props} />;
  }
  if (action === 'scroll') {
    return <DesktopScrollResponse {...props} />;
  }
  if (action === 'drag') {
    return <DesktopDragResponse {...props} />;
  }
  if (action === 'move_cursor') {
    return <DesktopMoveCursorResponse {...props} />;
  }
  if (action === 'get_cursor_position') {
    return <DesktopGetCursorPositionResponse {...props} />;
  }
  const result = extractTypedOutput<{
    success?: boolean;
    operation?: string;
    x?: number;
    y?: number;
    typed?: string;
    direction?: string;
    amount?: number;
    screenshotPath?: string;
  }>(props._meta?.result, props._meta);
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <Move3D size={12} />
        <span className="font-medium text-xs">{t('toolResponse.desktopInput')}</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolResponse.labels.success'), value: result?.success },
          { label: t('toolResponse.labels.operation'), value: result?.operation },
          { label: t('toolResponse.labels.x'), value: result?.x },
          { label: t('toolResponse.labels.y'), value: result?.y },
          { label: t('toolResponse.labels.typed'), value: result?.typed },
          { label: t('toolResponse.labels.direction'), value: result?.direction },
          { label: t('toolResponse.labels.amount'), value: result?.amount },
          { label: t('toolResponse.labels.screenshot'), value: result?.screenshotPath, mono: true },
        ]}
      />
    </div>
  );
});
DesktopInputResponse.displayName = 'DesktopInputResponse';
