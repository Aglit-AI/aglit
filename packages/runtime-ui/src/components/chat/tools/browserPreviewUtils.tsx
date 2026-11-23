import { memo } from 'react';

import { Globe } from 'lucide-react';

import { ToolPillIcon } from '../shared/ToolPillIcon';

export const BrowserToolIcon = memo(
  ({ appIcon, size = 12 }: { appIcon?: string | null; size?: number }) =>
    appIcon ? (
      <ToolPillIcon src={appIcon} sizeClassName="h-3.5 w-3.5" fallback={<Globe size={size} />} />
    ) : (
      <Globe size={size} />
    )
);
BrowserToolIcon.displayName = 'BrowserToolIcon';

const formatValue = (value: unknown) => {
  if (value === null || value === undefined || value === '') return null;
  if (Array.isArray(value)) {
    const items = value
      .filter(item => item !== null && item !== undefined && String(item).trim().length > 0)
      .map(item => String(item));
    return items.length > 0 ? items.join(', ') : null;
  }
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
};

export type KeyValueRow = {
  label: string;
  value?: unknown;
  mono?: boolean;
};

export const KeyValueGrid = memo(
  ({ rows, valueLineClamp = 3 }: { rows: KeyValueRow[]; valueLineClamp?: number }) => {
    const items = rows
      .map(row => ({ ...row, displayValue: formatValue(row.value) }))
      .filter((row): row is KeyValueRow & { displayValue: string } => Boolean(row.displayValue));

    if (items.length === 0) return null;

    const valueClampStyle =
      valueLineClamp > 0
        ? {
            display: '-webkit-box',
            WebkitBoxOrient: 'vertical' as const,
            WebkitLineClamp: valueLineClamp,
            overflow: 'hidden',
          }
        : undefined;

    return (
      <div className="grid grid-cols-[90px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[10px]">
        {items.map(item => (
          <div key={item.label} className="contents">
            <div className="truncate tool-preview-secondary">{item.label}</div>
            <div
              title={item.displayValue}
              style={valueClampStyle}
              className={`break-words text-right tool-preview-text ${item.mono ? 'font-mono' : ''}`}
            >
              {item.displayValue}
            </div>
          </div>
        ))}
      </div>
    );
  }
);
KeyValueGrid.displayName = 'KeyValueGrid';
