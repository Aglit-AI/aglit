import { useTypedTranslation } from '@/i18n';

import { memo } from 'react';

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
    <div className="space-y-1 rounded border tool-preview-border tool-preview-raised px-2 py-1.5 tool-preview-text">
      <div className="mb-1 text-[9px] uppercase tracking-wide tool-preview-secondary">
        {t('toolRequest.labels.count')}: {items.length}
      </div>
      <ul className="list-disc space-y-1 pl-4">
        {items.map((item, index) => (
          <li key={index} className="break-words text-[10px] tool-preview-text">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
});
AddTodosRequest.displayName = 'AddTodosRequest';
