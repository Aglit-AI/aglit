import { memo, type ReactNode } from 'react';

export type ToolPreviewHeaderTone = 'default' | 'success' | 'error' | 'warning' | 'info';

interface ToolPreviewHeaderProps {
  icon?: ReactNode;
  title: string;
  tone?: ToolPreviewHeaderTone;
}

const TOOL_PREVIEW_HEADER_TONES: Record<ToolPreviewHeaderTone, string> = {
  default: 'text-foreground',
  success: 'text-foreground',
  error: 'text-foreground',
  warning: 'text-foreground',
  info: 'text-foreground',
};

export const ToolPreviewHeader = memo(
  ({ icon, title, tone = 'default' }: ToolPreviewHeaderProps) => (
    <div
      className={`flex min-w-0 items-center gap-1.5 ${TOOL_PREVIEW_HEADER_TONES[tone]} [&>svg]:h-3 [&>svg]:w-3 [&>svg]:shrink-0`}
    >
      {icon}
      <span className="truncate text-[11px] font-medium leading-tight">{title}</span>
    </div>
  )
);
ToolPreviewHeader.displayName = 'ToolPreviewHeader';
