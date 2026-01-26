/**
 * Desktop tool request components - macOS desktop automation
 */
import { useTypedTranslation } from '@/i18n';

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

import { KeyValueGrid } from '../../browserPreviewUtils';
import { ToolRequestProps } from '../../shared';

// p1_desktop_view
export const DesktopViewRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <Monitor size={12} className="text-blue-400" />
        <span className="font-medium text-xs">
          {appId ? t('toolRequest.viewApp', { appId }) : t('toolRequest.viewDesktop')}
        </span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopViewRequest.displayName = 'DesktopViewRequest';

// p1_desktop_click
export const DesktopClickRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const x = args.x as number | undefined;
  const y = args.y as number | undefined;
  const clickType = (args.clickType || args.click_type) as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-blue-300">
        <MousePointer size={12} />
        <span className="font-medium text-xs">
          {clickType === 'double'
            ? t('toolRequest.doubleClick')
            : clickType === 'right'
              ? t('toolRequest.rightClick')
              : t('toolRequest.click')}{' '}
          {appId ? t('toolRequest.clickInApp', { appId }) : ''}
        </span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {x !== undefined && y !== undefined && (
        <div className="text-[10px] text-slate-500">
          {t('toolRequest.position')}: ({x}, {y})
        </div>
      )}
    </div>
  );
});
DesktopClickRequest.displayName = 'DesktopClickRequest';

// p1_desktop_type
export const DesktopTypeRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const text = args.text as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-amber-300">
        <Type size={12} />
        <span className="font-medium text-xs">
          {t('toolRequest.typeInApp')} {appId ? t('toolRequest.clickInApp', { appId }) : ''}
        </span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {text && (
        <pre className="px-2 py-1.5 rounded bg-slate-900 border border-slate-700/60 text-[10px] text-slate-300 font-mono overflow-x-auto max-h-[80px]">
          {text.length > 200 ? text.slice(0, 200) + '...' : text}
        </pre>
      )}
    </div>
  );
});
DesktopTypeRequest.displayName = 'DesktopTypeRequest';

// p1_desktop_scroll
export const DesktopScrollRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const direction = args.direction as string | undefined;
  const amount = args.amount as number | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <ArrowDownUp size={12} className="text-blue-400" />
        <span className="font-medium text-xs">
          {t('toolRequest.scroll', { direction })}{' '}
          {appId ? t('toolRequest.scrollInApp', { appId }) : ''}
        </span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {amount && (
        <div className="text-[10px] text-slate-500">
          {t('toolRequest.labels.amount')}: {amount}px
        </div>
      )}
    </div>
  );
});
DesktopScrollRequest.displayName = 'DesktopScrollRequest';

// p1_desktop_open
export const DesktopOpenRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-emerald-300">
        <AppWindow size={12} />
        <span className="font-medium text-xs">
          {t('toolRequest.openApp', { appId: appId || t('toolRequest.desktopApp') })}
        </span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopOpenRequest.displayName = 'DesktopOpenRequest';

// p1_desktop_close
export const DesktopCloseRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-rose-300">
        <XCircle size={12} />
        <span className="font-medium text-xs">
          {t('toolRequest.closeApp', { appId: appId || t('toolRequest.desktopApp') })}
        </span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopCloseRequest.displayName = 'DesktopCloseRequest';

// p1_desktop_screenshot
export const DesktopScreenshotRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-blue-300">
        <Camera size={12} />
        <span className="font-medium text-xs">
          {appId ? t('toolRequest.screenshotApp', { appId }) : t('toolRequest.screenshotDesktop')}
        </span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopScreenshotRequest.displayName = 'DesktopScreenshotRequest';

// p1_desktop_drag
export const DesktopDragRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const startX = (args.startX || args.start_x) as number | undefined;
  const startY = (args.startY || args.start_y) as number | undefined;
  const endX = (args.endX || args.end_x) as number | undefined;
  const endY = (args.endY || args.end_y) as number | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-blue-300">
        <Move size={12} />
        <span className="font-medium text-xs">{t('toolRequest.drag')}</span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {startX !== undefined && startY !== undefined && endX !== undefined && endY !== undefined && (
        <div className="text-[10px] text-slate-500">
          {t('toolRequest.fromTo', { startX, startY, endX, endY })}
        </div>
      )}
    </div>
  );
});
DesktopDragRequest.displayName = 'DesktopDragRequest';

// p1_desktop_focus_window
export const DesktopFocusWindowRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const windowTitle = args.windowTitle as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-blue-300">
        <Focus size={12} />
        <span className="font-medium text-xs">
          {t('toolRequest.focusWindow', {
            target: appId || windowTitle || t('toolRequest.desktopWindow'),
          })}
        </span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopFocusWindowRequest.displayName = 'DesktopFocusWindowRequest';

// p1_desktop_get_cursor_position
export const DesktopGetCursorPositionRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <Crosshair size={12} className="text-blue-400" />
        <span className="font-medium text-xs">{t('toolRequest.getCursorPosition')}</span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopGetCursorPositionRequest.displayName = 'DesktopGetCursorPositionRequest';

// p1_desktop_move_cursor
export const DesktopMoveCursorRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const x = args.x as number | undefined;
  const y = args.y as number | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-blue-300">
        <Move3D size={12} />
        <span className="font-medium text-xs">{t('toolRequest.moveCursor')}</span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {x !== undefined && y !== undefined && (
        <div className="text-[10px] text-slate-500">{t('toolRequest.toPosition', { x, y })}</div>
      )}
    </div>
  );
});
DesktopMoveCursorRequest.displayName = 'DesktopMoveCursorRequest';

// p1_desktop_get_displays
export const DesktopGetDisplaysRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <Layout size={12} className="text-blue-400" />
        <span className="font-medium text-xs">{t('toolRequest.getDisplayInfo')}</span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopGetDisplaysRequest.displayName = 'DesktopGetDisplaysRequest';

// p1_desktop_list_open_applications
export const DesktopListOpenApplicationsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <List size={12} className="text-blue-400" />
        <span className="font-medium text-xs">{t('toolRequest.listOpenApps')}</span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopListOpenApplicationsRequest.displayName = 'DesktopListOpenApplicationsRequest';

// p1_desktop_menu_structure
export const DesktopMenuStructureRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <Menu size={12} className="text-blue-400" />
        <span className="font-medium text-xs">
          {t('toolRequest.getMenuStructure')}{' '}
          {appId ? t('toolRequest.getMenuStructureFor', { appId }) : ''}
        </span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopMenuStructureRequest.displayName = 'DesktopMenuStructureRequest';

// p1_desktop_select_menu
export const DesktopSelectMenuRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const menuPath = args.menuPath as string[] | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-blue-300">
        <Menu size={12} />
        <span className="font-medium text-xs">{t('toolRequest.selectMenu')}</span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {menuPath && menuPath.length > 0 && (
        <div className="text-[10px] text-slate-400">{menuPath.join(' → ')}</div>
      )}
      {appId && (
        <div className="text-[10px] text-slate-500">
          {t('toolRequest.labels.app')}: {appId}
        </div>
      )}
    </div>
  );
});
DesktopSelectMenuRequest.displayName = 'DesktopSelectMenuRequest';

// p1_desktop_set_bounds
export const DesktopSetBoundsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const width = args.width as number | undefined;
  const height = args.height as number | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-blue-300">
        <Square size={12} />
        <span className="font-medium text-xs">
          {t('toolRequest.setWindowBounds')}{' '}
          {appId ? t('toolRequest.setWindowBoundsFor', { appId }) : ''}
        </span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {width && height && (
        <div className="text-[10px] text-slate-500">
          {t('toolRequest.size')}: {width} x {height}
        </div>
      )}
    </div>
  );
});
DesktopSetBoundsRequest.displayName = 'DesktopSetBoundsRequest';

// p1_desktop_start_recording
export const DesktopStartRecordingRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const display = args.display as number | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-rose-300">
        <Video size={12} />
        <span className="font-medium text-xs">{t('toolRequest.startRecording')}</span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
      {display && (
        <div className="text-[10px] text-slate-500">
          {t('toolRequest.labels.display')}: {display}
        </div>
      )}
    </div>
  );
});
DesktopStartRecordingRequest.displayName = 'DesktopStartRecordingRequest';

// p1_desktop_stop_recording
export const DesktopStopRecordingRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <VideoOff size={12} className="text-rose-400" />
        <span className="font-medium text-xs">{t('toolRequest.stopRecording')}</span>
      </div>
      {reason && <div className="text-[10px] text-slate-500 italic">{reason}</div>}
    </div>
  );
});
DesktopStopRecordingRequest.displayName = 'DesktopStopRecordingRequest';

// p1_desktop (action=open/close/focus/list) - legacy app actions
export const DesktopAppRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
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
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <AppWindow size={12} className="text-blue-400" />
        <span className="font-medium text-xs">
          {t('toolRequest.desktopApp')} {action ? `(${action})` : ''} {appId ?? ''}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.appId'), value: appId, mono: true },
          { label: t('toolRequest.labels.appName'), value: appName },
          { label: t('toolRequest.labels.windowId'), value: windowId },
          { label: t('toolRequest.labels.windowTitle'), value: windowTitle },
          { label: t('toolRequest.labels.reason'), value: reason },
        ]}
      />
    </div>
  );
});
DesktopAppRequest.displayName = 'DesktopAppRequest';

// p1_desktop (action=view/screenshot/update_bounds/close/get_menu/select_menu/etc) - window actions
export const DesktopWindowRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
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
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <Layout size={12} className="text-blue-400" />
        <span className="font-medium text-xs">
          {t('toolRequest.desktopWindow')} {action ? `(${action})` : ''} {appId ?? ''}
        </span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.appId'), value: appId, mono: true },
          { label: t('toolRequest.labels.windowId'), value: windowId },
          { label: t('toolRequest.labels.windowTitle'), value: windowTitle },
          { label: t('toolRequest.labels.format'), value: format },
          { label: t('toolRequest.labels.filename'), value: filename },
          { label: t('toolRequest.labels.x'), value: x },
          { label: t('toolRequest.labels.y'), value: y },
          { label: t('toolRequest.labels.width'), value: width },
          { label: t('toolRequest.labels.height'), value: height },
          { label: t('toolRequest.labels.visible'), value: ensureVisible },
          { label: t('toolRequest.labels.menuPath'), value: menuPath },
          { label: t('toolRequest.labels.menuBar'), value: menuBar },
          { label: t('toolRequest.labels.maxDepth'), value: maxDepth },
          { label: t('toolRequest.labels.timeout'), value: timeoutMs },
          { label: t('toolRequest.labels.exactMatch'), value: exactMatch },
          { label: t('toolRequest.labels.process'), value: processName },
          { label: t('toolRequest.labels.display'), value: display },
          { label: t('toolRequest.labels.session'), value: sessionId, mono: true },
        ]}
      />
    </div>
  );
});
DesktopWindowRequest.displayName = 'DesktopWindowRequest';

// p1_desktop (action=click/type/scroll/drag/move_cursor/etc) - input actions
export const DesktopInputRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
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
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5 text-slate-300">
        <Move3D size={12} className="text-blue-400" />
        <span className="font-medium text-xs">{t('toolRequest.desktopInput')}</span>
      </div>
      <KeyValueGrid
        rows={[
          { label: t('toolRequest.labels.action'), value: action },
          { label: t('toolRequest.labels.appId'), value: appId, mono: true },
          { label: t('toolRequest.labels.windowId'), value: windowId },
          { label: t('toolRequest.labels.x'), value: x },
          { label: t('toolRequest.labels.y'), value: y },
          { label: t('toolRequest.labels.clickType'), value: clickType },
          { label: t('toolRequest.labels.text'), value: text },
          { label: t('toolRequest.labels.submit'), value: submitCommand },
          { label: t('toolRequest.labels.delay'), value: delay },
          { label: t('toolRequest.labels.dismiss'), value: dismissAutocomplete },
          { label: t('toolRequest.labels.direction'), value: direction },
          { label: t('toolRequest.labels.amount'), value: amount },
          { label: t('toolRequest.labels.startX'), value: startX },
          { label: t('toolRequest.labels.startY'), value: startY },
          { label: t('toolRequest.labels.endX'), value: endX },
          { label: t('toolRequest.labels.endY'), value: endY },
          { label: t('toolRequest.labels.duration'), value: duration },
        ]}
      />
    </div>
  );
});
DesktopInputRequest.displayName = 'DesktopInputRequest';
