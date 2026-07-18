import { memo } from 'react';

import { List, XCircle } from 'lucide-react';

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
      <div className="space-y-1.5">
        <ToolPreviewHeader
          icon={isError ? <XCircle size={12} /> : <List size={12} />}
          title={isError ? 'Open apps unavailable' : 'Open apps'}
          tone={isError ? 'error' : 'default'}
        />
        {applications.length > 0 ? (
          <ul className="space-y-1 text-[10px] text-foreground">
            {applications.map(application => (
              <li key={application.name} className="flex min-w-0 gap-1.5">
                <span aria-hidden="true" className="text-muted-foreground">
                  •
                </span>
                <span className="min-w-0">
                  <span className="font-medium">{application.name}</span>
                  {application.windows.length > 0 ? (
                    <span className="text-muted-foreground">
                      {' — '}
                      {application.windows.slice(0, 3).join(', ')}
                      {application.windows.length > 3
                        ? ` (+${application.windows.length - 3} more)`
                        : ''}
                    </span>
                  ) : null}
                </span>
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

// p1_desktop now exposes its behavior through the action input. Keep one
// canonical response export for callers that render the canonical tool ID.
export const DesktopWindowResponse = DesktopListOpenApplicationsResponse;
