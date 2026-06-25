import { memo } from 'react';

import type { ToolPresentationModel } from '../../../stores/toolPresentationStore';

type ToolTitleProps = {
  presentation: Pick<ToolPresentationModel, 'operationLabel' | 'actionTitle' | 'label'>;
  maxLength?: number;
  className?: string;
};

const truncate = (value: string, maxLength: number): string => {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, Math.max(maxLength - 3, 0))}...`;
};

export const ToolTitle = memo(function ToolTitle({
  presentation,
  maxLength = 32,
  className = 'font-medium',
}: ToolTitleProps) {
  const rawLabel = presentation.operationLabel ? presentation.actionTitle : presentation.label;
  const label = maxLength > 0 ? truncate(rawLabel, maxLength) : rawLabel;
  return <span className={className}>{label}</span>;
});
