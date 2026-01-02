import { type CSSProperties, type ReactNode, memo } from 'react';

export interface StreamFooterProps {
  /** Content to display in the footer */
  children?: ReactNode;
  /** Additional CSS classes */
  className?: string;
  /** Inline styles */
  style?: CSSProperties;
}

/**
 * Shared footer component for stream previews.
 * Used by LiveStreamWindow and ToolLiveStreamPreview.
 */
export const StreamFooter = memo(function StreamFooter({
  children,
  className = '',
  style,
}: StreamFooterProps) {
  return (
    <div
      className={`shrink-0 border-t border-slate-700/60 bg-slate-900/95 px-3 py-2 text-xs text-slate-300 ${className}`}
      style={style}
    >
      {children ?? '\u00A0'}
    </div>
  );
});
