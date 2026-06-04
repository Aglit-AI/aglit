import { type ReactNode, memo } from 'react';

import { StreamFooter } from '../../shared/StreamFooter';
import type { LiveStreamWindowVariant } from './LiveStreamWindowHeader';

// Height constants for preview variant (py-1.5 = 6px * 2 + ~12px text)
export const PREVIEW_FOOTER_HEIGHT = 20;

export interface LiveStreamWindowFooterProps {
  /** Text to display in the footer */
  text?: string | null;
  /** Optional action controls displayed on the right side of the footer */
  actions?: ReactNode;
  /** Display variant - 'preview' for dock/compact view, 'full' for expanded window */
  variant?: LiveStreamWindowVariant;
}

/**
 * LiveStreamWindow footer wrapper.
 * Uses shared StreamFooter component.
 */
export const LiveStreamWindowFooter = memo(function LiveStreamWindowFooter({
  actions,
  text,
  variant = 'full',
}: LiveStreamWindowFooterProps) {
  const isPreview = variant === 'preview';

  // Preview uses semi-transparent bg for glass effect with backdrop-blur
  // Full uses opaque bg since there's no backdrop-blur
  const bgClass = isPreview ? '' : 'backdrop-blur-xl';

  // Match header padding: py-1.5 for preview, py-2 for full
  // No rounded corners needed - container's overflow-hidden handles clipping
  const paddingClass = isPreview ? 'py-1' : 'py-1.5';

  return (
    <StreamFooter
      className={`stream-window-footer-theme flex items-center gap-2 ${bgClass} ${paddingClass} ${
        isPreview ? 'text-[10.5px]' : 'text-[11.5px]'
      } ${isPreview ? '' : 'min-h-[28px]'}`}
      style={isPreview ? { height: `${PREVIEW_FOOTER_HEIGHT}px` } : undefined}
    >
      <span className="min-w-0 flex-1 truncate" title={text ?? undefined}>
        {text ?? '\u00A0'}
      </span>
      {actions ? <span className="ml-2 shrink-0">{actions}</span> : null}
    </StreamFooter>
  );
});
