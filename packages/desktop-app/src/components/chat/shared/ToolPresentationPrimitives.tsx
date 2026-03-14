import React from 'react';

import type { ToolPresentationModel } from '../../../stores/toolPresentationStore';
import { ToolPillIcon } from './ToolPillIcon';

type ToolPresentationIconProps = {
  presentation: Pick<ToolPresentationModel, 'glyph' | 'icon'>;
  iconClassName?: string;
};

export const ToolPresentationIcon: React.FC<ToolPresentationIconProps> = ({
  presentation,
  iconClassName = 'rounded-sm',
}) => {
  if (presentation.glyph) {
    return <>{presentation.glyph}</>;
  }
  if (presentation.icon) {
    return <ToolPillIcon src={presentation.icon} className={iconClassName} />;
  }
  return null;
};

type ToolBatchAvatarStackItem = {
  key: string;
  presentation: Pick<ToolPresentationModel, 'glyph' | 'icon'>;
};

type ToolBatchAvatarStackProps = {
  items: ToolBatchAvatarStackItem[];
  totalCount: number;
  maxVisible?: number;
  containerClassName?: string;
  avatarClassName?: string;
  overflowClassName?: string;
  iconClassName?: string;
};

export const ToolBatchAvatarStack: React.FC<ToolBatchAvatarStackProps> = ({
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
            <ToolPresentationIcon presentation={item.presentation} iconClassName={iconClassName} />
          </span>
        ))}
      </span>
      {overflowCount > 0 ? <span className={overflowClassName}>+{overflowCount}</span> : null}
    </span>
  );
};
