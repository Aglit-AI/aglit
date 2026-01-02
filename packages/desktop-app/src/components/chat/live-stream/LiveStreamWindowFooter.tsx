import { memo } from 'react';

import { StreamFooter } from '../../shared/StreamFooter';
import type { LiveStreamWindowVariant } from './LiveStreamWindowHeader';

// Height constants for preview variant (py-1.5 = 6px * 2 + ~12px text)
export const PREVIEW_FOOTER_HEIGHT = 24;

export interface LiveStreamWindowFooterProps {
  /** Text to display in the footer */
  text?: string | null;
  /** Display variant - 'preview' for dock/compact view, 'full' for expanded window */
  variant?: LiveStreamWindowVariant;
}

/**
 * LiveStreamWindow footer wrapper.
 * Uses shared StreamFooter component.
 */
export const LiveStreamWindowFooter = memo(function LiveStreamWindowFooter({
  text,
  variant = 'full',
}: LiveStreamWindowFooterProps) {
  const isPreview = variant === 'preview';

  // Preview uses semi-transparent bg for glass effect with backdrop-blur
  // Full uses opaque bg since there's no backdrop-blur
  const bgClass = isPreview ? 'bg-slate-900/80' : 'bg-slate-900';

  // Match header padding: py-1.5 for preview, py-2 for full
  // No rounded corners needed - container's overflow-hidden handles clipping
  const paddingClass = isPreview ? 'py-1.5' : 'py-2';

  return (
    <StreamFooter
      className={`truncate ${bgClass} ${paddingClass} ${isPreview ? '' : 'min-h-[32px]'}`}
      style={isPreview ? { height: `${PREVIEW_FOOTER_HEIGHT}px` } : undefined}
    >
      <span title={text ?? undefined}>{text ?? '\u00A0'}</span>
    </StreamFooter>
  );
});
