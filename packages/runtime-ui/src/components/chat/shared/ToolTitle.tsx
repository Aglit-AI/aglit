import { memo } from 'react';

import type { ToolPresentationModel } from '../../../stores/toolPresentationStore';

type ToolTitleProps = {
  presentation: Partial<
    Pick<ToolPresentationModel, 'displayName' | 'operationLabel' | 'actionTitle' | 'label' | 'reason'>
  >;
  maxLength?: number;
  className?: string;
  isPending?: boolean;
};

export const formatToolPresentationCaption = (presentation: ToolTitleProps['presentation']): string =>
  presentation.actionTitle?.trim() || presentation.reason?.trim() ||
  presentation.operationLabel?.trim() || presentation.displayName?.trim() || 'Tool';

// Pending labels retain the exact audited reason, without rewriting its intent.
export const formatPendingToolTitle = (value: string): string =>
  value.trim() || 'Tool reason unavailable';

export const ToolTitle = memo(function ToolTitle({
  presentation,
  maxLength = 32,
  className = 'text-[11px] font-medium leading-[14px]',
}: ToolTitleProps) {
  const reason = formatToolPresentationCaption(presentation);
  const label = maxLength > 0 && reason.length > maxLength
    ? `${reason.slice(0, Math.max(maxLength - 3, 0))}...`
    : reason;
  return <span className={className}>{label}</span>;
});
