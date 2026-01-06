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
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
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

// p1_desktop_click
export const DesktopClickResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const x = args.x as number | undefined;
  const y = args.y as number | undefined;
  const framePath = getFramePath(_meta, true); // prefer beforeFrame to show where clicked
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-1.5">
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={12} /> : <MousePointer size={12} />}
        <span className="font-medium text-xs">
          {x !== undefined && y !== undefined
            ? t('toolResponse.clickedAt', { x, y })
            : t('toolResponse.clicked')}
        </span>
      </div>
      {frameUrl && (
        <div className="rounded overflow-hidden border border-slate-700/60">
          <SecureImage
            src={frameUrl}
            alt={t('toolResponse.clickLocation')}
            className="w-full h-auto max-h-[150px] object-contain bg-slate-900"
          />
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
  const displayText = text ? `"${text.slice(0, 30)}${text.length > 30 ? '...' : ''}"` : '';
  return (
    <div className="space-y-1.5">
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-amber-300'}`}>
        {isError ? <XCircle size={12} /> : <Type size={12} />}
        <span className="font-medium text-xs">
          {displayText
            ? t('toolResponse.typedText', { text: displayText })
            : t('toolResponse.typed')}
        </span>
      </div>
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
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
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
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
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
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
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

// p1_desktop_screenshot
export const DesktopScreenshotResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const framePath = getFramePath(_meta);
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-1.5">
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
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
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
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
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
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
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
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
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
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
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={12} /> : <Layout size={12} />}
        <span className="font-medium text-xs">{t('toolResponse.displayCount', { count })}</span>
      </div>
    </div>
  );
});
DesktopGetDisplaysResponse.displayName = 'DesktopGetDisplaysResponse';

// p1_desktop_list_open_applications
export const DesktopListOpenApplicationsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const result = extractTypedOutput<{ applications?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.applications) ? result.applications.length : 0;
  return (
    <div className="space-y-1.5">
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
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
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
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
  const menuPath = args.menuPath as string[] | undefined;
  return (
    <div className="space-y-1.5">
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={12} /> : <Menu size={12} />}
        <span className="font-medium text-xs">{t('toolResponse.menuSelected')}</span>
      </div>
      {menuPath && menuPath.length > 0 && (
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
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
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
      <div className={`flex items-center gap-1.5 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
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
          { label: t('toolResponse.labels.app'), value: result?.app },
          { label: t('toolResponse.labels.apps'), value: result?.apps },
          { label: t('toolResponse.labels.count'), value: result?.count },
          { label: t('toolResponse.labels.focused'), value: result?.focusedWindowId },
        ]}
      />
    </div>
  );
});
DesktopAppResponse.displayName = 'DesktopAppResponse';

// p1_desktop (action=view/screenshot/update_bounds/close/get_menu/select_menu/etc) - window actions
export const DesktopWindowResponse = memo((props: ToolResponseProps) => {
  const { t } = useTypedTranslation();
  const action = props.args.action as string | undefined;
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
          { label: t('toolResponse.labels.windows'), value: result?.windows },
          { label: t('toolResponse.labels.window'), value: result?.window },
          { label: t('toolResponse.labels.screenshot'), value: result?.screenshotPath, mono: true },
          { label: t('toolResponse.labels.bounds'), value: result?.bounds },
          { label: t('toolResponse.labels.menus'), value: result?.menus },
          { label: t('toolResponse.labels.displays'), value: result?.displays },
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
