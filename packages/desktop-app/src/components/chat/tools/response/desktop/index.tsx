/**
 * Desktop tool response components - macOS desktop automation
 */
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
import { ToolResponseProps, extractTypedOutput } from '../../shared';
import { KeyValueGrid } from '../../browserPreviewUtils';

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
  const framePath = getFramePath(_meta);
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Monitor size={16} />}
        <span className="font-medium">Desktop View</span>
      </div>
      {frameUrl && (
        <div className="rounded-lg overflow-hidden border border-slate-700/60">
          <SecureImage
            src={frameUrl}
            alt="Desktop view"
            className="w-full h-auto max-h-[300px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
DesktopViewResponse.displayName = 'DesktopViewResponse';

// p1_desktop_click
export const DesktopClickResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const x = args.x as number | undefined;
  const y = args.y as number | undefined;
  const framePath = getFramePath(_meta, true); // prefer beforeFrame to show where clicked
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <MousePointer size={16} />}
        <span className="font-medium">
          Clicked{x !== undefined && y !== undefined ? ` at (${x}, ${y})` : ''}
        </span>
      </div>
      {frameUrl && (
        <div className="rounded-lg overflow-hidden border border-slate-700/60">
          <SecureImage
            src={frameUrl}
            alt="Click location"
            className="w-full h-auto max-h-[300px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
DesktopClickResponse.displayName = 'DesktopClickResponse';

// p1_desktop_type
export const DesktopTypeResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const text = args.text as string | undefined;
  const framePath = getFramePath(_meta);
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-amber-300'}`}>
        {isError ? <XCircle size={16} /> : <Type size={16} />}
        <span className="font-medium">
          Typed {text ? `"${text.slice(0, 30)}${text.length > 30 ? '...' : ''}"` : ''}
        </span>
      </div>
      {frameUrl && (
        <div className="rounded-lg overflow-hidden border border-slate-700/60">
          <SecureImage
            src={frameUrl}
            alt="Typing result"
            className="w-full h-auto max-h-[300px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
DesktopTypeResponse.displayName = 'DesktopTypeResponse';

// p1_desktop_scroll
export const DesktopScrollResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const direction = args.direction as string | undefined;
  const framePath = getFramePath(_meta, true); // prefer beforeFrame to show scroll start
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <ArrowDownUp size={16} />}
        <span className="font-medium">Scrolled {direction || ''}</span>
      </div>
      {frameUrl && (
        <div className="rounded-lg overflow-hidden border border-slate-700/60">
          <SecureImage
            src={frameUrl}
            alt="Scroll location"
            className="w-full h-auto max-h-[300px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
DesktopScrollResponse.displayName = 'DesktopScrollResponse';

// p1_desktop_open
export const DesktopOpenResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const appId = args.appId as string | undefined;
  const framePath = getFramePath(_meta);
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <AppWindow size={16} />}
        <span className="font-medium">
          {isError ? 'Failed to open' : 'Opened'} {appId || 'App'}
        </span>
      </div>
      {frameUrl && (
        <div className="rounded-lg overflow-hidden border border-slate-700/60">
          <SecureImage
            src={frameUrl}
            alt="App opened"
            className="w-full h-auto max-h-[300px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
DesktopOpenResponse.displayName = 'DesktopOpenResponse';

// p1_desktop_close
export const DesktopCloseResponse = memo(({ args, isError }: ToolResponseProps) => {
  const appId = args.appId as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <CheckCircle2 size={16} />}
        <span className="font-medium">
          {isError ? 'Failed to close' : 'Closed'} {appId || 'App'}
        </span>
      </div>
    </div>
  );
});
DesktopCloseResponse.displayName = 'DesktopCloseResponse';

// p1_desktop_screenshot
export const DesktopScreenshotResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const framePath = getFramePath(_meta);
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Camera size={16} />}
        <span className="font-medium">{isError ? 'Screenshot Failed' : 'Screenshot Captured'}</span>
      </div>
      {frameUrl && (
        <div className="rounded-lg overflow-hidden border border-slate-700/60">
          <SecureImage
            src={frameUrl}
            alt="Screenshot"
            className="w-full h-auto max-h-[300px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
DesktopScreenshotResponse.displayName = 'DesktopScreenshotResponse';

// p1_desktop_drag
export const DesktopDragResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const startX = (args.startX || args.start_x) as number | undefined;
  const startY = (args.startY || args.start_y) as number | undefined;
  const endX = (args.endX || args.end_x) as number | undefined;
  const endY = (args.endY || args.end_y) as number | undefined;
  const framePath = getFramePath(_meta);
  const frameUrl = framePath ? resolveSessionAssetSrc([framePath]) : null;
  return (
    <div className="space-y-3">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Move size={16} />}
        <span className="font-medium">
          Dragged from ({startX}, {startY}) to ({endX}, {endY})
        </span>
      </div>
      {frameUrl && (
        <div className="rounded-lg overflow-hidden border border-slate-700/60">
          <SecureImage
            src={frameUrl}
            alt="Drag result"
            className="w-full h-auto max-h-[300px] object-contain bg-slate-900"
          />
        </div>
      )}
    </div>
  );
});
DesktopDragResponse.displayName = 'DesktopDragResponse';

// p1_desktop_focus_window
export const DesktopFocusWindowResponse = memo(({ args, isError }: ToolResponseProps) => {
  const appId = args.appId as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Focus size={16} />}
        <span className="font-medium">
          {isError ? 'Failed to focus' : 'Focused'} {appId || 'Window'}
        </span>
      </div>
    </div>
  );
});
DesktopFocusWindowResponse.displayName = 'DesktopFocusWindowResponse';

// p1_desktop_get_cursor_position
export const DesktopGetCursorPositionResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ x?: number; y?: number }>(_meta?.result, _meta);
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Crosshair size={16} />}
        <span className="font-medium">Cursor Position</span>
      </div>
      {result?.x !== undefined && result?.y !== undefined && (
        <div className="text-sm text-slate-400">
          ({result.x}, {result.y})
        </div>
      )}
    </div>
  );
});
DesktopGetCursorPositionResponse.displayName = 'DesktopGetCursorPositionResponse';

// p1_desktop_move_cursor
export const DesktopMoveCursorResponse = memo(({ args, isError }: ToolResponseProps) => {
  const x = args.x as number | undefined;
  const y = args.y as number | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Move3D size={16} />}
        <span className="font-medium">
          Cursor Moved{x !== undefined && y !== undefined ? ` to (${x}, ${y})` : ''}
        </span>
      </div>
    </div>
  );
});
DesktopMoveCursorResponse.displayName = 'DesktopMoveCursorResponse';

// p1_desktop_get_displays
export const DesktopGetDisplaysResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ displays?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.displays) ? result.displays.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Layout size={16} />}
        <span className="font-medium">
          {count} Display{count !== 1 ? 's' : ''}
        </span>
      </div>
    </div>
  );
});
DesktopGetDisplaysResponse.displayName = 'DesktopGetDisplaysResponse';

// p1_desktop_list_open_applications
export const DesktopListOpenApplicationsResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const result = extractTypedOutput<{ applications?: unknown[] }>(_meta?.result, _meta);
  const count = Array.isArray(result?.applications) ? result.applications.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <List size={16} />}
        <span className="font-medium">
          {count} Open App{count !== 1 ? 's' : ''}
        </span>
      </div>
    </div>
  );
});
DesktopListOpenApplicationsResponse.displayName = 'DesktopListOpenApplicationsResponse';

// p1_desktop_menu_structure
export const DesktopMenuStructureResponse = memo(({ args, isError, _meta }: ToolResponseProps) => {
  const appId = args.appId as string | undefined;
  const result = extractTypedOutput<{ menus?: unknown[] }>(_meta?.result, _meta);
  const menuCount = Array.isArray(result?.menus) ? result.menus.length : 0;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Menu size={16} />}
        <span className="font-medium">Menu Structure {appId ? `for ${appId}` : ''}</span>
      </div>
      {menuCount > 0 && (
        <div className="text-xs text-slate-500">
          {menuCount} menu item{menuCount !== 1 ? 's' : ''}
        </div>
      )}
    </div>
  );
});
DesktopMenuStructureResponse.displayName = 'DesktopMenuStructureResponse';

// p1_desktop_select_menu
export const DesktopSelectMenuResponse = memo(({ args, isError }: ToolResponseProps) => {
  const menuPath = args.menuPath as string[] | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Menu size={16} />}
        <span className="font-medium">Menu Selected</span>
      </div>
      {menuPath && menuPath.length > 0 && (
        <div className="text-xs text-slate-400">{menuPath.join(' → ')}</div>
      )}
    </div>
  );
});
DesktopSelectMenuResponse.displayName = 'DesktopSelectMenuResponse';

// p1_desktop_set_bounds
export const DesktopSetBoundsResponse = memo(({ args, isError }: ToolResponseProps) => {
  const appId = args.appId as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <Square size={16} />}
        <span className="font-medium">
          Window Bounds {isError ? 'Failed' : 'Set'} {appId ? `for ${appId}` : ''}
        </span>
      </div>
    </div>
  );
});
DesktopSetBoundsResponse.displayName = 'DesktopSetBoundsResponse';

// p1_desktop_start_recording
export const DesktopStartRecordingResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const sessionId = _meta?.sessionId as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-rose-400'}`}>
        {isError ? <XCircle size={16} /> : <Video size={16} />}
        <span className="font-medium">{isError ? 'Recording Failed' : 'Recording Started'}</span>
      </div>
      {sessionId && <div className="text-xs text-slate-500">Session: {sessionId}</div>}
    </div>
  );
});
DesktopStartRecordingResponse.displayName = 'DesktopStartRecordingResponse';

// p1_desktop_stop_recording
export const DesktopStopRecordingResponse = memo(({ isError, _meta }: ToolResponseProps) => {
  const filePath = _meta?.filePath as string | undefined;
  return (
    <div className="space-y-2">
      <div className={`flex items-center gap-2 ${isError ? 'text-rose-300' : 'text-emerald-300'}`}>
        {isError ? <XCircle size={16} /> : <VideoOff size={16} />}
        <span className="font-medium">
          {isError ? 'Stop Recording Failed' : 'Recording Stopped'}
        </span>
      </div>
      {filePath && <div className="text-xs text-slate-400 break-all">{filePath}</div>}
    </div>
  );
});
DesktopStopRecordingResponse.displayName = 'DesktopStopRecordingResponse';

// p1_desktop (action=open/close/focus/list) - legacy app actions
export const DesktopAppResponse = memo((props: ToolResponseProps) => {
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
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <AppWindow size={16} />
        <span className="font-medium">Desktop App</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: 'Success', value: result?.success },
          { label: 'Operation', value: result?.operation },
          { label: 'App', value: result?.app },
          { label: 'Apps', value: result?.apps },
          { label: 'Count', value: result?.count },
          { label: 'Focused', value: result?.focusedWindowId },
        ]}
      />
    </div>
  );
});
DesktopAppResponse.displayName = 'DesktopAppResponse';

// p1_desktop (action=view/screenshot/update_bounds/close/get_menu/select_menu/etc) - window actions
export const DesktopWindowResponse = memo((props: ToolResponseProps) => {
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
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Layout size={16} />
        <span className="font-medium">Desktop Window</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: 'Success', value: result?.success },
          { label: 'Operation', value: result?.operation },
          { label: 'Windows', value: result?.windows },
          { label: 'Window', value: result?.window },
          { label: 'Screenshot', value: result?.screenshotPath, mono: true },
          { label: 'Bounds', value: result?.bounds },
          { label: 'Menus', value: result?.menus },
          { label: 'Displays', value: result?.displays },
          { label: 'Primary', value: result?.primaryDisplay },
          { label: 'Recording', value: result?.recordingId, mono: true },
          { label: 'File', value: result?.filePath, mono: true },
          { label: 'Duration', value: result?.duration },
        ]}
      />
    </div>
  );
});
DesktopWindowResponse.displayName = 'DesktopWindowResponse';

// p1_desktop (action=click/type/scroll/drag/move_cursor/etc) - input actions
export const DesktopInputResponse = memo((props: ToolResponseProps) => {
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
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Move3D size={16} />
        <span className="font-medium">Desktop Input</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: 'Success', value: result?.success },
          { label: 'Operation', value: result?.operation },
          { label: 'X', value: result?.x },
          { label: 'Y', value: result?.y },
          { label: 'Typed', value: result?.typed },
          { label: 'Direction', value: result?.direction },
          { label: 'Amount', value: result?.amount },
          { label: 'Screenshot', value: result?.screenshotPath, mono: true },
        ]}
      />
    </div>
  );
});
DesktopInputResponse.displayName = 'DesktopInputResponse';
