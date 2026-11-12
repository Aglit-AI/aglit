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
}: {
  args: Record<string, unknown>;
  reason?: string | null;
  previewUnavailable?: boolean;
}): React.ReactElement {
  const argumentRows = buildSafeApprovalRequestRows(args).slice(0, 10);
  const rows =
    argumentRows.length > 0
      ? argumentRows
      : reason?.trim()
        ? [{ label: 'Requested action', value: reason.trim() }]
        : [];

  return (
    <div className="space-y-1">
      {previewUnavailable ? (
        <div className="flex items-center gap-1.5 rounded-md bg-neutral-100 px-2 py-1.5 text-[10px] leading-[14px] text-neutral-600" role="status">
          <ImageOff size={12} aria-hidden="true" />
          Screenshot unavailable. Review the request details below.
        </div>
      ) : null}
      <ToolPreviewHeader title="Request details" />
      {rows.length > 0 ? <KeyValueGrid rows={rows} /> : (
        <p className="text-[10px] leading-[14px] text-neutral-600">No additional request details were provided.</p>
      )}
    </div>
  );
}
