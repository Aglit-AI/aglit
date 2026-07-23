import { type ReactNode } from 'react';

/**
 * Mobile fullscreen keeps controls in a fixed safe-area dock. The dock is
 * deliberately fixed: dragging it competes with remote desktop drag gestures
 * and can place controls over important desktop content.
 */
export function MobileDraggableActionRail({
  children,
  fullscreen = false,
  rotated = false,
}: {
  children: ReactNode;
  fullscreen?: boolean;
  rotated?: boolean;
}) {
  if (!fullscreen) {
    return (
      <div
        data-dock-action="true"
        data-testid="webrtc-live-stream-action-rail"
        data-aglit-fixed-inline-action-rail="true"
        className="pointer-events-auto fixed right-3 top-[max(3.5rem,var(--aglit-native-safe-area-top,env(safe-area-inset-top,0px)))] z-[80] flex max-h-[calc(100dvh-5rem)] w-12 touch-manipulation flex-col items-center overflow-y-auto rounded-2xl border border-white/25 bg-black py-1 text-white shadow-xl"
      >
        {children}
      </div>
    );
  }

  if (rotated) {
    return (
      <div
        data-dock-action="true"
        data-testid="webrtc-live-stream-action-rail"
        data-aglit-fixed-safe-area-action-rail="true"
        data-aglit-rotated-action-rail="true"
        className="pointer-events-auto fixed bottom-0 left-0 right-0 z-[80] box-border flex touch-manipulation flex-row items-center overflow-x-auto overflow-y-hidden border-t border-white/25 bg-black px-1 text-white shadow-xl"
        style={{
          height:
            'calc(3rem + max(var(--aglit-native-safe-area-bottom, 0px), env(safe-area-inset-bottom, 0px)))',
          paddingBottom:
            'max(var(--aglit-native-safe-area-bottom, 0px), env(safe-area-inset-bottom, 0px))',
          paddingLeft:
            'max(0.25rem, var(--aglit-native-safe-area-left, env(safe-area-inset-left, 0px)))',
          paddingRight:
            'max(0.25rem, var(--aglit-native-safe-area-right, env(safe-area-inset-right, 0px)))',
          boxShadow: '0 -8px 24px rgba(0, 0, 0, 0.24)',
        }}
      >
        {children}
      </div>
    );
  }

  return (
    <div
      data-dock-action="true"
      data-testid="webrtc-live-stream-action-rail"
      data-aglit-fixed-safe-area-action-rail="true"
      className="pointer-events-auto fixed bottom-0 left-0 top-0 z-[80] flex touch-manipulation flex-col items-center overflow-y-auto overflow-x-hidden bg-black py-1 text-white"
      style={{
        width: 'max(3rem, var(--aglit-native-safe-area-left, env(safe-area-inset-left, 0px)))',
        paddingTop:
          'max(0.25rem, var(--aglit-native-safe-area-top, env(safe-area-inset-top, 0px)))',
        paddingBottom:
          'max(0.25rem, var(--aglit-native-safe-area-bottom, env(safe-area-inset-bottom, 0px)))',
        borderRight: '1px solid rgba(255, 255, 255, 0.24)',
        boxShadow: '8px 0 24px rgba(0, 0, 0, 0.24)',
      }}
    >
      {children}
    </div>
  );
}
