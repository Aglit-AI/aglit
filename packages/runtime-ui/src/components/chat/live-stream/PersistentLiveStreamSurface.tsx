import {
  type ReactNode,
  type RefCallback,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import { LiveStreamSurfaceActivity } from './liveStreamSurfaceActivity';

type PersistentLiveStreamSurfaceProps = {
  target: HTMLElement | null;
  children: ReactNode;
  animate?: boolean;
  transitionName?: string;
  surfaceRef?: RefCallback<HTMLDivElement>;
  passThroughPointerEvents?: boolean;
};

const REPARENT_TRANSITION_MS = 260;

const readLocalTargetBounds = (host: HTMLElement, target: HTMLElement) => {
  const coordinateRoot = host.parentElement;
  if (!coordinateRoot || !coordinateRoot.isConnected || !target.isConnected) {
    return null;
  }

  const rootRect = coordinateRoot.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  if (targetRect.width <= 0 || targetRect.height <= 0) {
    return null;
  }

  // Chat presentation uses a FLIP scale while moving between the dock and fullscreen. Both the
  // target and this host share that transformed parent, so convert viewport coordinates back into
  // the parent's unscaled coordinate space before positioning the host.
  const scaleX =
    rootRect.width > 0 && coordinateRoot.clientWidth > 0
      ? rootRect.width / coordinateRoot.clientWidth
      : 1;
  const scaleY =
    rootRect.height > 0 && coordinateRoot.clientHeight > 0
      ? rootRect.height / coordinateRoot.clientHeight
      : 1;

  return {
    left: (targetRect.left - rootRect.left) / scaleX + coordinateRoot.scrollLeft,
    top: (targetRect.top - rootRect.top) / scaleY + coordinateRoot.scrollTop,
    width: targetRect.width / scaleX,
    height: targetRect.height / scaleY,
    targetRect,
  };
};

/**
 * Keeps one live-media subtree mounted beneath the persistent ChatDialog while its bounds move
 * between compact and fullscreen layout slots. The media host is deliberately never reparented
 * into a slot: React may replace those placeholders during a presentation change, and even a
 * same-commit append would briefly disconnect the video and its peer/input channel.
 */
export function PersistentLiveStreamSurface({
  target,
  children,
  animate = true,
  transitionName,
  surfaceRef,
  passThroughPointerEvents = false,
}: PersistentLiveStreamSurfaceProps) {
  const [surfaceVisible, setSurfaceVisible] = useState(false);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const activeAnimationRef = useRef<Animation | null>(null);
  const hasPositionRef = useRef(false);
  const setHostRef = useCallback(
    (node: HTMLDivElement | null) => {
      hostRef.current = node;
      surfaceRef?.(node);
    },
    [surfaceRef]
  );

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) {
      return;
    }

    const concealSurface = () => {
      // Preserve the mounted media connection while making a stale layout slot both invisible and
      // inert. Otherwise the host keeps its last absolute bounds and can intercept mobile taps
      // after the corresponding thumbnail or expanded pane has left the layout.
      setSurfaceVisible(false);
      host.style.visibility = 'hidden';
      host.style.pointerEvents = 'none';
    };

    if (!target) {
      concealSurface();
      return;
    }

    const syncBounds = (shouldAnimate: boolean) => {
      const bounds = readLocalTargetBounds(host, target);
      if (!bounds) {
        concealSurface();
        return;
      }

      const previousRect =
        animate && shouldAnimate && hasPositionRef.current ? host.getBoundingClientRect() : null;
      const { targetRect } = bounds;
      host.style.left = `${bounds.left}px`;
      host.style.top = `${bounds.top}px`;
      host.style.width = `${bounds.width}px`;
      host.style.height = `${bounds.height}px`;
      setSurfaceVisible(
        targetRect.bottom > 0 &&
          targetRect.right > 0 &&
          targetRect.top < window.innerHeight &&
          targetRect.left < window.innerWidth
      );
      host.style.visibility = 'visible';
      host.style.removeProperty('pointer-events');
      hasPositionRef.current = true;

      if (
        !animate ||
        !shouldAnimate ||
        !previousRect ||
        previousRect.width <= 0 ||
        previousRect.height <= 0 ||
        typeof host.animate !== 'function'
      ) {
        return;
      }

      const nextRect = host.getBoundingClientRect();
      if (nextRect.width <= 0 || nextRect.height <= 0) {
        return;
      }
      activeAnimationRef.current?.cancel();
      activeAnimationRef.current = host.animate(
        [
          {
            transform: `translate(${previousRect.left - nextRect.left}px, ${previousRect.top - nextRect.top}px) scale(${previousRect.width / nextRect.width}, ${previousRect.height / nextRect.height})`,
            transformOrigin: 'top left',
            borderRadius: '0.5rem',
          },
          {
            transform: 'translate(0, 0) scale(1, 1)',
            transformOrigin: 'top left',
            borderRadius: '0px',
          },
        ],
        {
          duration: REPARENT_TRANSITION_MS,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        }
      );
    };

    syncBounds(hasPositionRef.current);

    let pendingFrame: number | null = null;
    // A window resize can notify both observed elements and the viewport in one frame.
    // Keep the observer callback free of layout writes and measure the latest slot once.
    const scheduleBoundsSync = () => {
      if (pendingFrame !== null) return;
      pendingFrame = window.requestAnimationFrame(() => {
        pendingFrame = null;
        syncBounds(false);
      });
    };
    const observer =
      typeof ResizeObserver === 'function' ? new ResizeObserver(scheduleBoundsSync) : null;
    observer?.observe(target);
    if (host.parentElement) {
      observer?.observe(host.parentElement);
    }
    window.addEventListener('resize', scheduleBoundsSync);
    window.addEventListener('scroll', scheduleBoundsSync, true);

    return () => {
      observer?.disconnect();
      if (pendingFrame !== null) window.cancelAnimationFrame(pendingFrame);
      window.removeEventListener('resize', scheduleBoundsSync);
      window.removeEventListener('scroll', scheduleBoundsSync, true);
    };
  }, [animate, passThroughPointerEvents, target]);

  useLayoutEffect(
    () => () => {
      activeAnimationRef.current?.cancel();
    },
    []
  );

  return (
    <div
      ref={setHostRef}
      data-aglit-persistent-live-stream-surface="true"
      className={`absolute z-30 overflow-hidden ${
        passThroughPointerEvents ? 'aglit-persistent-stream-pass-through' : 'pointer-events-auto'
      }`}
      style={{
        left: 0,
        top: 0,
        width: 0,
        height: 0,
        minWidth: 0,
        minHeight: 0,
        visibility: 'hidden',
        viewTransitionName: transitionName,
      }}
    >
      <LiveStreamSurfaceActivity.Provider value={surfaceVisible}>
        {children}
      </LiveStreamSurfaceActivity.Provider>
    </div>
  );
}
