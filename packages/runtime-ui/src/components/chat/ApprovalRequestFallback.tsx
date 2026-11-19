import { ImageOff } from 'lucide-react';

import { KeyValueGrid } from './tools/browserPreviewUtils';
import { ToolPreviewHeader } from './tools/components/ToolPreviewHeader';

const SENSITIVE_ARGUMENT_PATTERN =
  /(^|_)(api_?key|authorization|cookie|credential|passcode|password|secret|token)($|_)/i;

const normalizeArgumentKey = (key: string): string =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toLowerCase();

const isUserFacingArgument = (key: string): boolean => {
  const normalized = normalizeArgumentKey(key);
  return (
    normalized.length > 0 &&
    !normalized.startsWith('x_aglit_ai_') &&
    !normalized.startsWith('__') &&
    !SENSITIVE_ARGUMENT_PATTERN.test(normalized)
  );
};

const formatLabel = (path: string[]): string =>
  path
    .map(segment =>
      normalizeArgumentKey(segment)
        .split('_')
        .filter(Boolean)
        .map(word => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ')
    )
    .join(' · ');

const formatValue = (value: unknown): string | null => {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed ? trimmed.slice(0, 1_000) : null;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'boolean') {
    return value ? 'Yes' : 'No';
  }
  if (
    Array.isArray(value) &&
    value.every(item => ['string', 'number', 'boolean'].includes(typeof item))
  ) {
    return (
      value
        .map(item => String(item))
        .join(', ')
        .slice(0, 1_000) || null
    );
  }
  return null;
};

export const buildSafeApprovalRequestRows = (
  value: unknown,
  path: string[] = [],
  depth = 0
): Array<{ label: string; value: string }> => {
  const formatted = formatValue(value);
  if (formatted && path.length > 0) {
    return [{ label: formatLabel(path), value: formatted }];
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth >= 2) {
    return [];
  }
  return Object.entries(value as Record<string, unknown>)
    .filter(([key]) => isUserFacingArgument(key))
    .flatMap(([key, nestedValue]) =>
      buildSafeApprovalRequestRows(nestedValue, [...path, key], depth + 1)
    );
};

export const hasApprovalRequestFallback = (
  args: Record<string, unknown>,
  reason?: string | null
): boolean => buildSafeApprovalRequestRows(args).length > 0 || Boolean(reason?.trim());

export function ApprovalRequestFallback({
  args,
  reason,
  previewUnavailable = false,
  nativeComputer = false,
  actionLabel,
}: {
  args: Record<string, unknown>;
  reason?: string | null;
  previewUnavailable?: boolean;
  nativeComputer?: boolean;
  actionLabel?: string | null;
}): React.ReactElement {
  // Native scripts and protected payloads can contain credential literals. Show
  // the supplied title and routing fields; never parse code to guess a target.
  const safeArgs = nativeComputer
    ? Object.fromEntries(Object.entries(args).filter(([key]) =>
        ['action', 'device_id', 'app_id', 'window_id', 'target_variable', 'stream_id', 'response'].includes(key)))
    : args;
  const argumentRows = buildSafeApprovalRequestRows(safeArgs).slice(0, 10);
  const requestTitle = nativeComputer && typeof args.title === 'string' ? args.title.trim() : '';
  const approvalRequest = nativeComputer && typeof args.x_aglit_ai_approval_request === 'string'
    ? args.x_aglit_ai_approval_request.trim().slice(0, 1_000)
    : '';
  const hasNativeTarget = ['app_id', 'window_id', 'target_variable', 'stream_id'].some(key => safeArgs[key]);
  const nativeRows = argumentRows.filter(row => row.label !== 'Action');
  const rows =
    nativeComputer
      ? nativeRows
      : argumentRows.length > 0
      ? argumentRows
      : reason?.trim()
        ? [{ label: 'Requested action', value: reason.trim() }]
        : [];

  return (
    <div className="space-y-1">
      {previewUnavailable && !nativeComputer ? (
        <div className="flex items-center gap-1.5 rounded-md bg-neutral-100 px-2 py-1.5 text-[10px] leading-[14px] text-neutral-600" role="status">
          <ImageOff size={12} aria-hidden="true" />
          No screenshot attached to this request.
        </div>
      ) : null}
      {nativeComputer ? (
        <div className="min-w-0 space-y-2 text-[10px] leading-[14px]">
          <div className="min-w-0 space-y-1">
            <p className="text-neutral-500">Requested action</p>
            <p className="whitespace-pre-wrap break-words text-[11px] font-medium leading-4 text-neutral-950">
              {approvalRequest || reason?.trim() || requestTitle || actionLabel?.trim() || 'Computer automation'}
            </p>
          </div>
          {!hasNativeTarget ? (
            <p className="break-words rounded-md border border-amber-200 bg-amber-50 px-2 py-1.5 text-amber-950" role="status">
              <span className="font-medium">App or window not specified.</span>{' '}
              The target cannot be confirmed from this request.
            </p>
          ) : null}
          {rows.length > 0 ? (
            <dl className="min-w-0 space-y-1.5 border-t border-neutral-200 pt-2">
              {rows.map(row => (
                <div key={row.label} className="min-w-0">
                  <dt className="text-neutral-500">{row.label === 'App Id' ? 'App' : row.label === 'Window Id' ? 'Window' : row.label === 'Target Variable' ? 'Saved target' : row.label}</dt>
                  <dd className="whitespace-pre-wrap break-words text-neutral-800 [overflow-wrap:anywhere]">{row.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      ) : (
        <>
          <ToolPreviewHeader title="Request details" />
          {rows.length > 0 ? <KeyValueGrid rows={rows} /> : (
            <p className="text-[10px] leading-[14px] text-neutral-600">No additional request details were provided.</p>
          )}
        </>
      )}
    </div>
  );
}
