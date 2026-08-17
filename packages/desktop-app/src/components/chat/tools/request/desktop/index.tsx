/**
 * Desktop tool request components - macOS desktop automation
 */
import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { KeyValueGrid } from '../../browserPreviewUtils';
import { RequestHeader } from '../../components/BaseToolPreview';
import { ToolRequestProps } from '../../shared';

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

// p1_desktop_view
export const DesktopViewRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <RequestHeader
        title={appId ? t('toolRequest.viewApp', { appId }) : t('toolRequest.viewDesktop')}
        reason={reason}
      />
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
      <RequestHeader
        title={`${
          clickType === 'double'
            ? t('toolRequest.doubleClick')
            : clickType === 'right'
              ? t('toolRequest.rightClick')
              : t('toolRequest.click')
        }${appId ? ` ${t('toolRequest.clickInApp', { appId })}` : ''}`}
        reason={reason}
      />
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
      <RequestHeader
        title={`${t('toolRequest.typeInApp')}${appId ? ` ${t('toolRequest.clickInApp', { appId })}` : ''}`}
        reason={reason}
      />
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
      <RequestHeader
        title={`${t('toolRequest.scroll', { direction })}${appId ? ` ${t('toolRequest.scrollInApp', { appId })}` : ''}`}
        reason={reason}
      />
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
      <RequestHeader
        title={t('toolRequest.openApp', { appId: appId || t('toolRequest.desktopApp') })}
        reason={reason}
      />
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
      <RequestHeader
        title={t('toolRequest.closeApp', { appId: appId || t('toolRequest.desktopApp') })}
        reason={reason}
      />
    </div>
  );
});
DesktopCloseRequest.displayName = 'DesktopCloseRequest';

// p1_desktop action=screenshot
export const DesktopScreenshotRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <RequestHeader
        title={
          appId ? t('toolRequest.screenshotApp', { appId }) : t('toolRequest.screenshotDesktop')
        }
        reason={reason}
      />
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
      <RequestHeader title={t('toolRequest.drag')} reason={reason} />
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
  const appName = args.appName as string | undefined;
  const windowTitle = args.windowTitle as string | undefined;
  const windowId = args.windowId as number | string | undefined;
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  const target = appName || windowTitle || appId || (windowId ? `#${windowId}` : undefined);
  return (
    <div className="space-y-1.5">
      <RequestHeader
        title={t('toolRequest.focusWindow', {
          target: target || t('toolRequest.desktopWindow'),
        })}
        reason={reason}
      />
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
      <RequestHeader title={t('toolRequest.getCursorPosition')} reason={reason} />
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
      <RequestHeader title={t('toolRequest.moveCursor')} reason={reason} />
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
      <RequestHeader title={t('toolRequest.getDisplayInfo')} reason={reason} />
    </div>
  );
});
DesktopGetDisplaysRequest.displayName = 'DesktopGetDisplaysRequest';

// p1_desktop action=list_apps
export const DesktopListOpenApplicationsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <RequestHeader title={t('toolRequest.listOpenApps')} reason={reason} />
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
      <RequestHeader
        title={`${t('toolRequest.getMenuStructure')}${appId ? ` ${t('toolRequest.getMenuStructureFor', { appId })}` : ''}`}
        reason={reason}
      />
    </div>
  );
});
DesktopMenuStructureRequest.displayName = 'DesktopMenuStructureRequest';

// p1_desktop_select_menu
export const DesktopSelectMenuRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const appId = args.appId as string | undefined;
  const menuPath = normalizeMenuPath(args.menuPath);
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <RequestHeader title={t('toolRequest.selectMenu')} reason={reason} />
      {menuPath.length > 0 && (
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
      <RequestHeader
        title={`${t('toolRequest.setWindowBounds')}${appId ? ` ${t('toolRequest.setWindowBoundsFor', { appId })}` : ''}`}
        reason={reason}
      />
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
      <RequestHeader title={t('toolRequest.startRecording')} reason={reason} />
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
      <RequestHeader title={t('toolRequest.stopRecording')} reason={reason} />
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
      <RequestHeader
        title={`${t('toolRequest.desktopApp')}${action ? ` (${action})` : ''}${appId ? ` ${appId}` : ''}`}
        reason={reason}
      />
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
  if (action === 'list_apps') {
    return <DesktopListOpenApplicationsRequest args={args} />;
  }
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
      <RequestHeader
        title={`${t('toolRequest.desktopWindow')}${action ? ` (${action})` : ''}${appId ? ` ${appId}` : ''}`}
      />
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
      <RequestHeader title={t('toolRequest.desktopInput')} />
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
