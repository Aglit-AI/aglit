import { useEffect, useRef, useState, type ReactNode } from 'react';

const IDLE_DIM_MS = 4000;

/** Dims the fullscreen dock after a few idle seconds; any touch inside wakes it. */
function useIdleDim(enabled: boolean) {
  const [idle, setIdle] = useState(false);
  const timerRef = useRef<number | null>(null);
  const wake = () => {
    setIdle(false);
    if (timerRef.current != null) window.clearTimeout(timerRef.current);
    if (enabled) timerRef.current = window.setTimeout(() => setIdle(true), IDLE_DIM_MS);
  };
  useEffect(() => {
    wake();
    return () => {
      if (timerRef.current != null) window.clearTimeout(timerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
  return { idle: enabled && idle, wake };
}

/**
 * Mobile fullscreen keeps controls in a fixed safe-area dock. The dock is
 * deliberately fixed: dragging it competes with remote desktop drag gestures
 * and can place controls over important desktop content. In fullscreen it is a
 * floating translucent capsule inside the same reserved footprint.
 */
export function MobileDraggableActionRail({
  children,
  fullscreen = false,
  landscape = false,
  landscapeSide = 'right',
}: {
  children: ReactNode;
  fullscreen?: boolean;
  landscape?: boolean;
  landscapeSide?: 'left' | 'right';
}) {
  const { idle, wake } = useIdleDim(fullscreen);

  if (!fullscreen) {
    return (
      <div
        data-dock-action="true"
        data-testid="webrtc-live-stream-action-rail"
        data-aglit-fixed-inline-action-rail="true"
        className="aglit-material-dock pointer-events-auto fixed right-3 top-[max(3.5rem,var(--aglit-native-safe-area-top,env(safe-area-inset-top,0px)))] z-[80] flex max-h-[calc(100dvh-5rem)] w-12 touch-manipulation flex-col items-center overflow-y-auto rounded-2xl py-1 text-white"
      >
        {children}
      </div>
    );
  }

  const wakeHandlers = { onPointerDownCapture: wake, onTouchStartCapture: wake };

  if (!landscape) {
    return (
      <div
        data-dock-action="true"
        data-testid="webrtc-live-stream-action-rail"
        data-aglit-fixed-safe-area-action-rail="true"
        data-aglit-portrait-action-rail="true"
        className="pointer-events-none fixed bottom-0 left-0 right-0 z-[80] box-border flex items-center"
        style={{
          height:
            'calc(3.5rem + max(var(--aglit-native-safe-area-bottom, 0px), env(safe-area-inset-bottom, 0px)))',
          paddingBottom:
            'max(0.25rem, var(--aglit-native-safe-area-bottom, 0px), env(safe-area-inset-bottom, 0px))',
          paddingLeft:
            'max(0.625rem, var(--aglit-native-safe-area-left, env(safe-area-inset-left, 0px)))',
          paddingRight:
            'max(0.625rem, var(--aglit-native-safe-area-right, env(safe-area-inset-right, 0px)))',
        }}
      >
        <div
          {...wakeHandlers}
          data-idle={idle ? 'true' : undefined}
          className="aglit-material-dock pointer-events-auto flex h-[3.25rem] min-w-0 flex-1 touch-manipulation flex-row items-center overflow-x-auto overflow-y-hidden rounded-[22px] px-1 text-white"
        >
          {children}
        </div>
      </div>
    );
  }

  return (
    <div
      data-dock-action="true"
      data-testid="webrtc-live-stream-action-rail"
      data-aglit-fixed-safe-area-action-rail="true"
      data-aglit-landscape-action-rail="true"
      data-aglit-landscape-action-rail-side={landscapeSide}
      className="pointer-events-none fixed bottom-0 top-0 z-[80] flex flex-col"
      style={{
        width: '3.5rem',
        left: landscapeSide === 'left' ? 0 : 'auto',
        right: landscapeSide === 'right' ? 0 : 'auto',
        paddingTop:
          'max(0.5rem, var(--aglit-native-safe-area-top, env(safe-area-inset-top, 0px)))',
        paddingBottom:
          'max(0.5rem, var(--aglit-native-safe-area-bottom, env(safe-area-inset-bottom, 0px)))',
        paddingLeft: landscapeSide === 'left' ? '0.25rem' : 0,
        paddingRight: landscapeSide === 'right' ? '0.25rem' : 0,
      }}
    >
      <div
        {...wakeHandlers}
        data-idle={idle ? 'true' : undefined}
        className="aglit-material-dock pointer-events-auto flex min-h-0 w-full flex-1 touch-manipulation flex-col items-center overflow-y-auto overflow-x-hidden rounded-[22px] py-1 text-white"
      >
        {children}
      </div>
    </div>
  );
}
