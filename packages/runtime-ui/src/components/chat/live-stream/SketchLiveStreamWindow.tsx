import { Suspense, lazy, memo } from 'react';

import type { SketchLiveStreamWindowProps } from './SketchLiveStreamWindowContent';
import {
  PREVIEW_HEIGHT_BORDERLESS,
  PREVIEW_HEIGHT_SIDE,
  PREVIEW_HEIGHT_SIDE_COMPACT,
} from './live-stream-props';

export type { SketchLiveStreamWindowProps } from './SketchLiveStreamWindowContent';

// The editor and its styles are only needed when a sketch is actually opened.
// Keep them out of ordinary chat startup on web and mobile.
const SketchContent = lazy(() =>
  import('./SketchLiveStreamWindowContent').then(module => ({
    default: module.SketchLiveStreamWindow,
  }))
);

export const SketchLiveStreamWindow = memo(function SketchLiveStreamWindow(
  props: SketchLiveStreamWindowProps
) {
  return (
    <Suspense
      fallback={
        <div
          className="flex h-full w-full items-center justify-center bg-neutral-50"
          role="status"
          aria-label="Loading sketch"
          style={
            props.variant === 'preview'
              ? {
                  height: props.borderless
                    ? PREVIEW_HEIGHT_BORDERLESS
                    : props.compact
                      ? PREVIEW_HEIGHT_SIDE_COMPACT
                      : PREVIEW_HEIGHT_SIDE,
                }
              : undefined
          }
        >
          <div
            className="h-5 w-5 rounded-full border-2 border-neutral-200 border-t-neutral-500 motion-safe:animate-spin"
            aria-hidden="true"
          />
        </div>
      }
    >
      <SketchContent {...props} />
    </Suspense>
  );
});
