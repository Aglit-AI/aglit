import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

import { Circle } from 'lucide-react';

import { ToolRequestProps } from '../../shared';

/** Request preview for p1_todo action=add - shows the items being added */
export const AddTodosRequest = memo(({ args }: ToolRequestProps) => {
  const { t } = useTypedTranslation();
  const itemsFromArray: string[] = Array.isArray(args.items)
    ? args.items
        .filter((item): item is string => typeof item === 'string')
        .map(item => item.trim())
        .filter(item => item.length > 0)
    : [];
  const fallbackSingleItem = [
    args.item,
    args.todo,
    args.content,
    args.text,
    args.message,
    typeof args.item === 'object' && args.item !== null
      ? (args.item as Record<string, unknown>).content
      : undefined,
  ].find((value): value is string => typeof value === 'string' && value.trim().length > 0);
  const items: string[] =
    itemsFromArray.length > 0 ? itemsFromArray : fallbackSingleItem ? [fallbackSingleItem] : [];

  return (
    <div className="rounded border border-slate-700/60 bg-slate-900/60 px-2 py-1.5 space-y-1">
      <div className="text-[9px] text-slate-500 uppercase tracking-wide mb-1">
        {t('toolRequest.labels.count')}: {items.length}
      </div>
      {items.map((item, index) => (
        <div key={index} className="flex items-start gap-1.5 text-[10px]">
          <Circle size={10} className="text-slate-400 shrink-0 mt-0.5" />
          <span className="text-slate-300">{item}</span>
        </div>
      ))}
    </div>
  );
});
AddTodosRequest.displayName = 'AddTodosRequest';
