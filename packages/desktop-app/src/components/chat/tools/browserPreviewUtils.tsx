import { memo } from 'react';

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

export const KeyValueGrid = memo(({ rows }: { rows: KeyValueRow[] }) => {
  const items = rows
    .map(row => ({ ...row, displayValue: formatValue(row.value) }))
    .filter(row => row.displayValue);

  if (items.length === 0) return null;

  return (
    <div className="grid grid-cols-[90px_minmax(0,1fr)] gap-x-2 gap-y-1 text-[10px]">
      {items.map(item => (
        <div key={item.label} className="contents">
          <div className="text-slate-500 truncate">{item.label}</div>
          <div
            className={`text-slate-300 text-right break-words ${
              item.mono ? 'font-mono' : ''
            }`}
          >
            {item.displayValue}
          </div>
        </div>
      ))}
    </div>
  );
});
KeyValueGrid.displayName = 'KeyValueGrid';
