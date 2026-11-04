import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { KeyValueGrid } from '../../browserPreviewUtils';
import { RequestHeader } from '../../components/BaseToolPreview';
import { ToolRequestProps } from '../../shared';

/**
 * Desktop tool request components - macOS desktop automation
 */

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
export const DesktopGetDisplaysRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <RequestHeader title={t('toolRequest.getDisplayInfo')} reason={reason} />
    </div>
  );
});
export const DesktopListOpenApplicationsRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <RequestHeader title={t('toolRequest.listOpenApps')} reason={reason} />
    </div>
  );
});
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
export const DesktopStopRecordingRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const reason = args.x_aglit_ai_tool_reason as string | undefined;
  return (
    <div className="space-y-1.5">
      <RequestHeader title={t('toolRequest.stopRecording')} reason={reason} />
    </div>
  );
});
