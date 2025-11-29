import { memo } from 'react';

import type { LiveStreamWindowVariant } from './LiveStreamWindowHeader';

// Height constants for preview variant
export const PREVIEW_FOOTER_HEIGHT = 28;

export interface LiveStreamWindowFooterProps {
  /** Text to display in the footer */
  text?: string | null;
  /** Display variant - 'preview' for dock/compact view, 'full' for expanded window */
  variant?: LiveStreamWindowVariant;
}

/**
 * Standardized footer for all LiveStreamWindow variants.
 * Displays annotation text or status message.
 */
export const LiveStreamWindowFooter = memo(function LiveStreamWindowFooter({
  text,
  variant = 'full',
}: LiveStreamWindowFooterProps) {
  const isPreview = variant === 'preview';

  // Footer classes based on variant
  // Full variant uses bg-slate-950 to match the container/header background
  const footerClasses = isPreview
    ? 'flex items-center border-t border-slate-800/80 bg-slate-900/60 px-3 text-xs text-slate-200 shrink-0 rounded-b-xl'
    : 'flex items-center border-t border-slate-800/70 bg-slate-950 px-4 py-2 shrink-0 min-h-[36px] rounded-b-2xl';

  return (
    <div
      className={footerClasses}
      style={isPreview ? { height: `${PREVIEW_FOOTER_HEIGHT}px` } : undefined}
    >
      <span
        className={`block w-full truncate leading-tight ${isPreview ? '' : 'text-[11px] text-slate-300'}`}
        title={text ?? undefined}
      >
        {text ?? '\u00A0'}
      </span>
    </div>
  );
});
