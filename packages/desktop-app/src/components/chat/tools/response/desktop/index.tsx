import { memo } from 'react';

import { AppWindow, XCircle } from 'lucide-react';

import { ToolPreviewHeader } from '../../components/ToolPreviewHeader';
import { ToolResponseProps, extractTypedOutput } from '../../shared';

const toRecord = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;

export const DesktopListOpenApplicationsResponse = memo(
  ({ result, isError, _meta }: ToolResponseProps) => {
    const output = extractTypedOutput<{ applications?: unknown[]; apps?: unknown[] }>(
      result,
      _meta
    );
    const rawApplications: unknown[] = Array.isArray(output?.applications)
      ? output.applications
      : Array.isArray(output?.apps)
        ? output.apps
        : [];
    const applications: Array<{ name: string; windows: string[] }> = Array.from(
      rawApplications
        .reduce<Map<string, { name: string; windows: string[] }>>((byIdentity, application) => {
          const record = toRecord(application);
          if (!record) return byIdentity;
          const name =
            (typeof record.name === 'string' && record.name) ||
            (typeof record.appName === 'string' && record.appName) ||
            'Application';
          const identity =
            (typeof record.appId === 'string' && record.appId) ||
            (typeof record.bundleId === 'string' && record.bundleId) ||
            name;
          const windows = Array.isArray(record.windows)
            ? record.windows
                .map(window => {
                  const windowRecord = toRecord(window);
                  return (
                    (typeof windowRecord?.title === 'string' && windowRecord.title) ||
                    (typeof windowRecord?.windowTitle === 'string' && windowRecord.windowTitle) ||
                    null
                  );
                })
                .filter((title): title is string => Boolean(title))
            : [];
          const current = byIdentity.get(identity);
          byIdentity.set(identity, {
            name,
            windows: Array.from(new Set([...(current?.windows ?? []), ...windows])),
          });
          return byIdentity;
        }, new Map())
        .values()
    );
    return (
      <div className="space-y-2">
        <ToolPreviewHeader
          icon={isError ? <XCircle size={12} /> : <AppWindow size={12} />}
          title={isError ? 'Opened apps unavailable' : `Opened apps · ${applications.length}`}
          tone={isError ? 'error' : 'default'}
        />
        {applications.length > 0 ? (
          <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {applications.map(application => (
              <li
                key={application.name}
                className="min-w-0 rounded-lg border border-border/70 bg-muted/35 px-2 py-1.5"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <AppWindow size={11} className="shrink-0 text-muted-foreground" />
                  <span className="truncate text-[11px] font-medium text-foreground">
                    {application.name}
                  </span>
                </div>
                <div className="mt-0.5 truncate pl-[17px] text-[9px] text-muted-foreground">
                  {application.windows.length > 0 ? (
                    <>
                      {application.windows.slice(0, 3).join(', ')}
                      {application.windows.length > 3
                        ? ` (+${application.windows.length - 3} more)`
                        : ''}
                    </>
                  ) : (
                    'No titled windows'
                  )}
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <div className="text-[10px] italic text-muted-foreground">No open apps reported.</div>
        )}
      </div>
    );
  }
);
DesktopListOpenApplicationsResponse.displayName = 'DesktopListOpenApplicationsResponse';

export const DesktopFocusWindowResponse = memo(
  ({ args, result, isError, _meta }: ToolResponseProps) => {
    const output = extractTypedOutput<{
      appId?: string;
      appName?: string;
      windowId?: number | string;
      windowTitle?: string;
    }>(result, _meta);
    const argsRecord = toRecord(args) ?? {};
    const metadata = toRecord(_meta) ?? {};
    const appName =
      output?.appName ??
      (typeof metadata.appName === 'string' ? metadata.appName : undefined) ??
      (typeof argsRecord.appName === 'string' ? argsRecord.appName : undefined);
    const windowTitle =
      output?.windowTitle ??
      (typeof metadata.windowTitle === 'string' ? metadata.windowTitle : undefined) ??
      (typeof argsRecord.windowTitle === 'string' ? argsRecord.windowTitle : undefined);
    const appId =
      output?.appId ??
      (typeof metadata.appId === 'string' ? metadata.appId : undefined) ??
      (typeof argsRecord.appId === 'string' ? argsRecord.appId : undefined);
    const windowId =
      output?.windowId ??
      (typeof metadata.windowId === 'number' || typeof metadata.windowId === 'string'
        ? metadata.windowId
        : undefined) ??
      (typeof argsRecord.windowId === 'number' || typeof argsRecord.windowId === 'string'
        ? argsRecord.windowId
        : undefined);
    const target = appName || windowTitle || appId || (windowId ? `window #${windowId}` : null);

    return (
      <div className="space-y-1.5">
        <ToolPreviewHeader
          icon={isError ? <XCircle size={12} /> : <AppWindow size={12} />}
          title={isError ? 'Window focus failed' : target ? `Focused ${target}` : 'Window focused'}
          tone={isError ? 'error' : 'default'}
        />
        {windowTitle && windowTitle !== target ? (
          <div className="truncate text-[10px] text-muted-foreground">{windowTitle}</div>
        ) : null}
      </div>
    );
  }
);
DesktopFocusWindowResponse.displayName = 'DesktopFocusWindowResponse';

// p1_desktop now exposes its behavior through the action input. Keep one
// canonical response export for callers that render the canonical tool ID.
export const DesktopWindowResponse = DesktopListOpenApplicationsResponse;
