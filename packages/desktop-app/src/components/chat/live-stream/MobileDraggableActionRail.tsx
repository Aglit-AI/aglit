import { type PointerEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';

type Position = { left: number; top: number };
type Insets = { top: number; right: number; bottom: number; left: number };

const EDGE_GAP = 12;
const POSITION_STORAGE_KEY = 'aglit.mobileDesktopActionRail.position.v1';

const readPersistedPosition = (): Position | null => {
  try {
    const parsed = JSON.parse(window.sessionStorage.getItem(POSITION_STORAGE_KEY) ?? 'null') as
      | Partial<Position>
      | null;
    return Number.isFinite(parsed?.left) && Number.isFinite(parsed?.top)
      ? { left: Number(parsed?.left), top: Number(parsed?.top) }
      : null;
  } catch {
    return null;
  }
};

const persistPosition = (position: Position): void => {
  try {
    window.sessionStorage.setItem(POSITION_STORAGE_KEY, JSON.stringify(position));
  } catch {
    // Embedded webviews may disable storage; in-memory dragging still works.
  }
};

const readSafeAreaInsets = (): Insets => {
  const probe = document.createElement('div');
  probe.style.cssText =
    'position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
  document.body.appendChild(probe);
  const style = getComputedStyle(probe);
  const insets = {
    top: Number.parseFloat(style.paddingTop) || 0,
    right: Number.parseFloat(style.paddingRight) || 0,
    bottom: Number.parseFloat(style.paddingBottom) || 0,
    left: Number.parseFloat(style.paddingLeft) || 0,
  };
  probe.remove();
  return insets;
};

export const clampMobileActionRailPosition = (
  position: Position,
  railSize: { width: number; height: number },
  viewport: { width: number; height: number },
  insets: Insets
): Position => ({
  left: Math.min(
    Math.max(position.left, insets.left + EDGE_GAP),
    Math.max(insets.left + EDGE_GAP, viewport.width - insets.right - EDGE_GAP - railSize.width)
  ),
  top: Math.min(
    Math.max(position.top, insets.top + EDGE_GAP),
    Math.max(insets.top + EDGE_GAP, viewport.height - insets.bottom - EDGE_GAP - railSize.height)
  ),
});

export function MobileDraggableActionRail({ children }: { children: ReactNode }) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ pointerId: number; offsetX: number; offsetY: number } | null>(null);
  const [position, setPosition] = useState<Position | null>(null);

  const clampPosition = useCallback((candidate: Position): Position => {
    const rail = railRef.current;
    const rect = rail?.getBoundingClientRect();
    return clampMobileActionRailPosition(
      candidate,
      { width: rect?.width ?? 56, height: rect?.height ?? 56 },
      { width: window.innerWidth, height: window.innerHeight },
      readSafeAreaInsets()
    );
  }, []);

  useEffect(() => {
    const placeOrClamp = (resetForOrientation = false) => {
      setPosition(current => {
        const retainedPosition = current ?? readPersistedPosition();
        if (retainedPosition && !resetForOrientation) return clampPosition(retainedPosition);
        const insets = readSafeAreaInsets();
        const rect = railRef.current?.getBoundingClientRect();
        const width = rect?.width ?? 56;
        // The larger horizontal safe inset identifies the Dynamic Island side in landscape.
        const islandOnLeft = insets.left > insets.right;
        const left = islandOnLeft
          ? window.innerWidth - insets.right - EDGE_GAP - width
          : insets.left + EDGE_GAP;
        return clampPosition({ left, top: insets.top + EDGE_GAP });
      });
    };
    placeOrClamp();
    const handleResize = () => placeOrClamp(false);
    const handleOrientationChange = () => placeOrClamp(true);
    window.addEventListener('resize', handleResize);
    window.addEventListener('orientationchange', handleOrientationChange);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('orientationchange', handleOrientationChange);
    };
  }, [clampPosition]);

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    const rect = railRef.current?.getBoundingClientRect();
    if (!rect) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
    };
  };

  const handlePointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    const nextPosition = clampPosition({
      left: event.clientX - drag.offsetX,
      top: event.clientY - drag.offsetY,
    });
    setPosition(nextPosition);
    persistPosition(nextPosition);
  };

  const handlePointerEnd = (event: PointerEvent<HTMLButtonElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) {
      dragRef.current = null;
      if (position) persistPosition(position);
    }
  };

  return (
    <div
      ref={railRef}
      data-dock-action="true"
      data-testid="webrtc-live-stream-action-rail"
      data-aglit-draggable-action-rail="true"
      className="pointer-events-auto fixed z-[80] flex max-h-[calc(100dvh-1.5rem)] w-14 touch-none flex-col items-center overflow-visible rounded-2xl px-1 py-1 backdrop-blur-md"
      style={{
        left: position?.left ?? EDGE_GAP,
        top: position?.top ?? EDGE_GAP,
        background: 'rgba(30, 41, 59, 0.92)',
        border: '1px solid rgba(15, 23, 42, 0.5)',
        boxShadow: '0 14px 34px rgba(15, 23, 42, 0.38), 0 0 0 1px rgba(255, 255, 255, 0.22) inset',
        color: '#ffffff',
      }}
    >
      <button
        type="button"
        aria-label="Move stream actions"
        className="mb-1 h-5 w-full cursor-grab touch-none rounded-md text-white/70 active:cursor-grabbing"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerEnd}
        onPointerCancel={handlePointerEnd}
      >
        <span aria-hidden="true">•••</span>
      </button>
      {children}
    </div>
  );
}
