/**
 * Desktop tool request components - macOS desktop automation
 */
import { memo } from 'react';

import {
  AppWindow,
  ArrowDownUp,
  Camera,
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

import { ToolRequestProps } from '../../shared';
import { KeyValueGrid } from '../../browserPreviewUtils';

// p1_desktop_view
export const DesktopViewRequest = memo(({ args }: ToolRequestProps) => {
  const appId = args.appId as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Monitor size={14} className="text-blue-400" />
        <span className="font-medium text-sm">View {appId || 'Desktop'}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopViewRequest.displayName = 'DesktopViewRequest';

// p1_desktop_click
export const DesktopClickRequest = memo(({ args }: ToolRequestProps) => {
  const appId = args.appId as string | undefined;
  const x = args.x as number | undefined;
  const y = args.y as number | undefined;
  const clickType = (args.clickType || args.click_type) as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <MousePointer size={14} />
        <span className="font-medium text-sm">
          {clickType === 'double'
            ? 'Double Click'
            : clickType === 'right'
              ? 'Right Click'
              : 'Click'}{' '}
          {appId ? `in ${appId}` : ''}
        </span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {x !== undefined && y !== undefined && (
        <div className="text-xs text-slate-500">
          Position: ({x}, {y})
        </div>
      )}
    </div>
  );
});
DesktopClickRequest.displayName = 'DesktopClickRequest';

// p1_desktop_type
export const DesktopTypeRequest = memo(({ args }: ToolRequestProps) => {
  const appId = args.appId as string | undefined;
  const text = args.text as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-amber-300">
        <Type size={14} />
        <span className="font-medium text-sm">Type {appId ? `in ${appId}` : ''}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {text && (
        <pre className="px-3 py-2 rounded bg-slate-900 border border-slate-700/60 text-xs text-slate-300 font-mono overflow-x-auto max-h-[100px]">
          {text.length > 200 ? text.slice(0, 200) + '...' : text}
        </pre>
      )}
    </div>
  );
});
DesktopTypeRequest.displayName = 'DesktopTypeRequest';

// p1_desktop_scroll
export const DesktopScrollRequest = memo(({ args }: ToolRequestProps) => {
  const appId = args.appId as string | undefined;
  const direction = args.direction as string | undefined;
  const amount = args.amount as number | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <ArrowDownUp size={14} className="text-blue-400" />
        <span className="font-medium text-sm">
          Scroll {direction} {appId ? `in ${appId}` : ''}
        </span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {amount && <div className="text-xs text-slate-500">Amount: {amount}px</div>}
    </div>
  );
});
DesktopScrollRequest.displayName = 'DesktopScrollRequest';

// p1_desktop_open
export const DesktopOpenRequest = memo(({ args }: ToolRequestProps) => {
  const appId = args.appId as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-emerald-300">
        <AppWindow size={14} />
        <span className="font-medium text-sm">Open {appId || 'App'}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopOpenRequest.displayName = 'DesktopOpenRequest';

// p1_desktop_close
export const DesktopCloseRequest = memo(({ args }: ToolRequestProps) => {
  const appId = args.appId as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <XCircle size={14} />
        <span className="font-medium text-sm">Close {appId || 'App'}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopCloseRequest.displayName = 'DesktopCloseRequest';

// p1_desktop_screenshot
export const DesktopScreenshotRequest = memo(({ args }: ToolRequestProps) => {
  const appId = args.appId as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Camera size={14} />
        <span className="font-medium text-sm">Screenshot {appId || 'Desktop'}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopScreenshotRequest.displayName = 'DesktopScreenshotRequest';

// p1_desktop_drag
export const DesktopDragRequest = memo(({ args }: ToolRequestProps) => {
  const startX = (args.startX || args.start_x) as number | undefined;
  const startY = (args.startY || args.start_y) as number | undefined;
  const endX = (args.endX || args.end_x) as number | undefined;
  const endY = (args.endY || args.end_y) as number | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Move size={14} />
        <span className="font-medium text-sm">Drag</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {startX !== undefined && startY !== undefined && endX !== undefined && endY !== undefined && (
        <div className="text-xs text-slate-500">
          From ({startX}, {startY}) to ({endX}, {endY})
        </div>
      )}
    </div>
  );
});
DesktopDragRequest.displayName = 'DesktopDragRequest';

// p1_desktop_focus_window
export const DesktopFocusWindowRequest = memo(({ args }: ToolRequestProps) => {
  const appId = args.appId as string | undefined;
  const windowTitle = args.windowTitle as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Focus size={14} />
        <span className="font-medium text-sm">Focus {appId || windowTitle || 'Window'}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopFocusWindowRequest.displayName = 'DesktopFocusWindowRequest';

// p1_desktop_get_cursor_position
export const DesktopGetCursorPositionRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Crosshair size={14} className="text-blue-400" />
        <span className="font-medium text-sm">Get Cursor Position</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopGetCursorPositionRequest.displayName = 'DesktopGetCursorPositionRequest';

// p1_desktop_move_cursor
export const DesktopMoveCursorRequest = memo(({ args }: ToolRequestProps) => {
  const x = args.x as number | undefined;
  const y = args.y as number | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Move3D size={14} />
        <span className="font-medium text-sm">Move Cursor</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {x !== undefined && y !== undefined && (
        <div className="text-xs text-slate-500">
          To: ({x}, {y})
        </div>
      )}
    </div>
  );
});
DesktopMoveCursorRequest.displayName = 'DesktopMoveCursorRequest';

// p1_desktop_get_displays
export const DesktopGetDisplaysRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Layout size={14} className="text-blue-400" />
        <span className="font-medium text-sm">Get Display Info</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopGetDisplaysRequest.displayName = 'DesktopGetDisplaysRequest';

// p1_desktop_list_open_applications
export const DesktopListOpenApplicationsRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <List size={14} className="text-blue-400" />
        <span className="font-medium text-sm">List Open Apps</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopListOpenApplicationsRequest.displayName = 'DesktopListOpenApplicationsRequest';

// p1_desktop_menu_structure
export const DesktopMenuStructureRequest = memo(({ args }: ToolRequestProps) => {
  const appId = args.appId as string | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Menu size={14} className="text-blue-400" />
        <span className="font-medium text-sm">
          Get Menu Structure {appId ? `for ${appId}` : ''}
        </span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopMenuStructureRequest.displayName = 'DesktopMenuStructureRequest';

// p1_desktop_select_menu
export const DesktopSelectMenuRequest = memo(({ args }: ToolRequestProps) => {
  const appId = args.appId as string | undefined;
  const menuPath = args.menuPath as string[] | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Menu size={14} />
        <span className="font-medium text-sm">Select Menu</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {menuPath && menuPath.length > 0 && (
        <div className="text-xs text-slate-400">{menuPath.join(' → ')}</div>
      )}
      {appId && <div className="text-xs text-slate-500">App: {appId}</div>}
    </div>
  );
});
DesktopSelectMenuRequest.displayName = 'DesktopSelectMenuRequest';

// p1_desktop_set_bounds
export const DesktopSetBoundsRequest = memo(({ args }: ToolRequestProps) => {
  const appId = args.appId as string | undefined;
  const width = args.width as number | undefined;
  const height = args.height as number | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-blue-300">
        <Square size={14} />
        <span className="font-medium text-sm">Set Window Bounds {appId ? `for ${appId}` : ''}</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {width && height && (
        <div className="text-xs text-slate-500">
          Size: {width} x {height}
        </div>
      )}
    </div>
  );
});
DesktopSetBoundsRequest.displayName = 'DesktopSetBoundsRequest';

// p1_desktop_start_recording
export const DesktopStartRecordingRequest = memo(({ args }: ToolRequestProps) => {
  const display = args.display as number | undefined;
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-rose-300">
        <Video size={14} />
        <span className="font-medium text-sm">Start Recording</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
      {display && <div className="text-xs text-slate-500">Display: {display}</div>}
    </div>
  );
});
DesktopStartRecordingRequest.displayName = 'DesktopStartRecordingRequest';

// p1_desktop_stop_recording
export const DesktopStopRecordingRequest = memo(({ args }: ToolRequestProps) => {
  const reason = (args.reason || args.x_aglit_ai_tool_reason) as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <VideoOff size={14} className="text-rose-400" />
        <span className="font-medium text-sm">Stop Recording</span>
      </div>
      {reason && <div className="text-xs text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopStopRecordingRequest.displayName = 'DesktopStopRecordingRequest';

// p1_desktop_app
export const DesktopAppRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string | undefined;
  if (action === 'open') {
    return <DesktopOpenRequest args={args} />;
  }
  if (action === 'close') {
    return <DesktopCloseRequest args={args} />;
  }
  if (action === 'focus') {
    return <DesktopFocusWindowRequest args={args} />;
  }
  if (action === 'list') {
    return <DesktopListOpenApplicationsRequest args={args} />;
  }
  const appId = args.appId as string | undefined;
  const appName = args.appName as string | undefined;
  const windowId = args.windowId as number | undefined;
  const windowTitle = args.windowTitle as string | undefined;
  const reason = args.reason as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <AppWindow size={14} className="text-blue-400" />
        <span className="font-medium text-sm">
          App {action ? `(${action})` : ''} {appId ?? ''}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: 'Action', value: action },
          { label: 'App ID', value: appId, mono: true },
          { label: 'App Name', value: appName },
          { label: 'Window ID', value: windowId },
          { label: 'Window Title', value: windowTitle },
          { label: 'Reason', value: reason },
        ]}
      />
    </div>
  );
});
DesktopAppRequest.displayName = 'DesktopAppRequest';

// p1_desktop_window
export const DesktopWindowRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string | undefined;
  if (action === 'view') {
    return <DesktopViewRequest args={args} />;
  }
  if (action === 'screenshot') {
    return <DesktopScreenshotRequest args={args} />;
  }
  if (action === 'update_bounds') {
    return <DesktopSetBoundsRequest args={args} />;
  }
  if (action === 'close') {
    return <DesktopCloseRequest args={args} />;
  }
  if (action === 'get_menu') {
    return <DesktopMenuStructureRequest args={args} />;
  }
  if (action === 'select_menu') {
    return <DesktopSelectMenuRequest args={args} />;
  }
  if (action === 'get_displays') {
    return <DesktopGetDisplaysRequest args={args} />;
  }
  if (action === 'start_recording') {
    return <DesktopStartRecordingRequest args={args} />;
  }
  if (action === 'stop_recording') {
    return <DesktopStopRecordingRequest args={args} />;
  }
  const appId = args.appId as string | undefined;
  const windowId = args.windowId as number | undefined;
  const windowTitle = args.windowTitle as string | undefined;
  const format = args.format as string | undefined;
  const filename = args.filename as string | undefined;
  const x = args.x as number | undefined;
  const y = args.y as number | undefined;
  const width = args.width as number | undefined;
  const height = args.height as number | undefined;
  const ensureVisible = args.ensureVisible as boolean | undefined;
  const menuPath = args.menuPath as string[] | undefined;
  const menuBar = args.menuBar as string | undefined;
  const maxDepth = args.maxDepth as number | undefined;
  const timeoutMs = args.timeoutMs as number | undefined;
  const exactMatch = args.exactMatch as boolean | undefined;
  const processName = args.processName as string | undefined;
  const display = args.display as number | undefined;
  const sessionId = args.sessionId as string | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Layout size={14} className="text-blue-400" />
        <span className="font-medium text-sm">
          Window {action ? `(${action})` : ''} {appId ?? ''}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: 'Action', value: action },
          { label: 'App ID', value: appId, mono: true },
          { label: 'Window ID', value: windowId },
          { label: 'Window Title', value: windowTitle },
          { label: 'Format', value: format },
          { label: 'Filename', value: filename },
          { label: 'X', value: x },
          { label: 'Y', value: y },
          { label: 'Width', value: width },
          { label: 'Height', value: height },
          { label: 'Visible', value: ensureVisible },
          { label: 'Menu Path', value: menuPath },
          { label: 'Menu Bar', value: menuBar },
          { label: 'Max Depth', value: maxDepth },
          { label: 'Timeout', value: timeoutMs },
          { label: 'Exact Match', value: exactMatch },
          { label: 'Process', value: processName },
          { label: 'Display', value: display },
          { label: 'Session', value: sessionId, mono: true },
        ]}
      />
    </div>
  );
});
DesktopWindowRequest.displayName = 'DesktopWindowRequest';

// p1_desktop_input
export const DesktopInputRequest = memo(({ args }: ToolRequestProps) => {
  const action = args.action as string | undefined;
  if (action === 'click') {
    return <DesktopClickRequest args={args} />;
  }
  if (action === 'type') {
    return <DesktopTypeRequest args={args} />;
  }
  if (action === 'scroll') {
    return <DesktopScrollRequest args={args} />;
  }
  if (action === 'drag') {
    return <DesktopDragRequest args={args} />;
  }
  if (action === 'move_cursor') {
    return <DesktopMoveCursorRequest args={args} />;
  }
  if (action === 'get_cursor_position') {
    return <DesktopGetCursorPositionRequest args={args} />;
  }
  const appId = args.appId as string | undefined;
  const x = args.x as number | undefined;
  const y = args.y as number | undefined;
  const windowId = args.windowId as number | undefined;
  const clickType = args.clickType as string | undefined;
  const text = args.text as string | undefined;
  const submitCommand = args.submit_command as boolean | undefined;
  const delay = args.delay as number | undefined;
  const dismissAutocomplete = args.dismissAutocomplete as boolean | undefined;
  const direction = args.direction as string | undefined;
  const amount = args.amount as number | undefined;
  const startX = args.startX as number | undefined;
  const startY = args.startY as number | undefined;
  const endX = args.endX as number | undefined;
  const endY = args.endY as number | undefined;
  const duration = args.duration as number | undefined;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-slate-300">
        <Move3D size={14} className="text-blue-400" />
        <span className="font-medium text-sm">Desktop Input</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: 'Action', value: action },
          { label: 'App ID', value: appId, mono: true },
          { label: 'Window ID', value: windowId },
          { label: 'X', value: x },
          { label: 'Y', value: y },
          { label: 'Click', value: clickType },
          { label: 'Text', value: text },
          { label: 'Submit', value: submitCommand },
          { label: 'Delay', value: delay },
          { label: 'Dismiss', value: dismissAutocomplete },
          { label: 'Direction', value: direction },
          { label: 'Amount', value: amount },
          { label: 'Start X', value: startX },
          { label: 'Start Y', value: startY },
          { label: 'End X', value: endX },
          { label: 'End Y', value: endY },
          { label: 'Duration', value: duration },
        ]}
      />
    </div>
  );
});
DesktopInputRequest.displayName = 'DesktopInputRequest';
