import { memo } from 'react';

import { StreamFooter } from '../../shared/StreamFooter';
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
 * LiveStreamWindow footer wrapper.
 * Uses shared StreamFooter component.
 */
export const LiveStreamWindowFooter = memo(function LiveStreamWindowFooter({
  text,
  variant = 'full',
}: LiveStreamWindowFooterProps) {
  const isPreview = variant === 'preview';

  return (
    <StreamFooter
      className={`truncate ${isPreview ? 'rounded-b-xl' : 'min-h-[36px] rounded-b-2xl'}`}
      style={isPreview ? { height: `${PREVIEW_FOOTER_HEIGHT}px` } : undefined}
    >
      <span title={text ?? undefined}>{text ?? '\u00A0'}</span>
    </StreamFooter>
  );
});
