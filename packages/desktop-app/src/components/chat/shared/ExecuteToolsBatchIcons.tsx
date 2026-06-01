import React from 'react';

import type { ToolExecutionRecord } from '@aglit-ai/types';

import type { ToolPresentationModel } from '../../../stores/toolPresentationStore';
import { resolveToolPresentationModel } from '../../../stores/toolPresentationStore';
import { ToolIcon } from './ToolIcon';

type ExecuteToolsBatchIconItem = {
  key: string;
  presentation: Pick<ToolPresentationModel, 'glyph' | 'icon'>;
};

type ExecuteToolsBatchIconsProps = {
  items: ExecuteToolsBatchIconItem[];
  totalCount: number;
  maxVisible?: number;
  containerClassName?: string;
  avatarClassName?: string;
  overflowClassName?: string;
  iconClassName?: string;
};

export const ExecuteToolsBatchIcons: React.FC<ExecuteToolsBatchIconsProps> = ({
  items,
  totalCount,
  maxVisible = 5,
  containerClassName = 'flex -space-x-1.5',
  avatarClassName = 'inline-flex h-5 w-5 items-center justify-center rounded-full border border-slate-700/70 bg-slate-900/85',
  overflowClassName = 'ml-1 text-[10px] text-slate-400',
  iconClassName = 'rounded-sm',
}) => {
  const visibleItems = items.slice(0, maxVisible);
  const overflowCount = Math.max(0, totalCount - visibleItems.length);

  return (
    <span className="flex items-center">
      <span className={containerClassName}>
        {visibleItems.map(item => (
          <span key={item.key} className={avatarClassName}>
            <ToolIcon presentation={item.presentation} iconClassName={iconClassName} />
          </span>
        ))}
      </span>
      {overflowCount > 0 ? <span className={overflowClassName}>+{overflowCount}</span> : null}
    </span>
  );
};

export const buildExecuteToolsBatchIconItems = (
  tools: ToolExecutionRecord[]
): ExecuteToolsBatchIconItem[] =>
  tools.map((tool, index) => ({
    key: `${tool.id || tool.toolUseId || tool.toolName || 'tool'}-${index}`,
    presentation: resolveToolPresentationModel({ execution: tool }),
  }));
