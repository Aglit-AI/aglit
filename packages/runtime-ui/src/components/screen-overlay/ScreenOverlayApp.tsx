/**
 * ScreenOverlayApp
 *
 * Transparent full-screen overlay for drawing borders around screen elements
 * that the AI is interacting with.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { ScreenOverlayState } from '../../../../desktop-app/shared/native/screen-overlay';
import { getAssetPath } from '../../utils/assets';
import { ElementBorder } from './ElementBorder';

// Types for the screen overlay API
declare global {
  interface Window {
    screenOverlayAPI?: {
      getState: () => Promise<ScreenOverlayState | null>;
      onSetState: (callback: (state: ScreenOverlayState) => void) => () => void;
      onClearState: (callback: () => void) => () => void;
      onDrawBorder: (callback: (bounds: BorderBounds) => void) => () => void;
      onClearBorders: (callback: () => void) => () => void;
      onCursorMove: (callback: (position: CursorPosition) => void) => () => void;
      onCursorClick: (callback: (position: CursorPosition) => void) => () => void;
      platform: string;
    };
  }
}

interface BorderBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  action?: 'view' | 'click' | 'type';
  toolName?: string;
  duration?: number;
}

interface CursorPosition {
  x: number;
  y: number;
  durationMs?: number;
}

interface ActiveBorder extends BorderBounds {
  id: string;
  createdAt: number;
}

interface ClickPulse extends CursorPosition {
  id: string;
}

const SCREEN_OVERLAY_STYLE_TEXT = `
@property --aglit-ring-angle {
  syntax: '<angle>';
  inherits: false;
  initial-value: 0deg;
}

.aglit-screen-overlay-root {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 2147483647;
  visibility: visible;
  opacity: 0;
  transition: opacity 120ms ease-out;
}

.aglit-screen-overlay-root.aglit-screen-overlay-visible {
  opacity: 1;
}

.aglit-screen-overlay-frame {
  position: absolute;
  inset: 4px;
  border-radius: 18px;
  padding: 6px;
  box-sizing: border-box;
  background: conic-gradient(
    from var(--aglit-ring-angle, 0deg),
    rgba(103, 232, 249, 0.05) 0deg,
    rgba(103, 232, 249, 0.1) 40deg,
    rgba(125, 211, 252, 0.95) 60deg,
    rgba(59, 130, 246, 0.98) 100deg,
    rgba(14, 165, 233, 0.62) 128deg,
    rgba(8, 47, 73, 0.16) 155deg,
    rgba(103, 232, 249, 0.05) 360deg
  );
  -webkit-mask:
    linear-gradient(#000 0 0) content-box,
    linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask:
    linear-gradient(#000 0 0) content-box,
    linear-gradient(#000 0 0);
  mask-composite: exclude;
  transform-origin: 50% 50%;
  box-shadow:
    0 0 0 1px rgba(2, 6, 23, 0.4),
    0 0 0 2px rgba(103, 232, 249, 0.72),
    0 0 14px rgba(56, 189, 248, 0.62),
    0 0 30px rgba(37, 99, 235, 0.38);
  animation:
    aglit-screen-overlay-sweep 1.9s linear infinite,
    aglit-screen-overlay-breathe 2.2s ease-in-out infinite;
}

.aglit-screen-overlay-badge {
  position: absolute;
  top: 18px;
  right: 12px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: min(56vw, 420px);
  padding: 4px 10px;
  border-radius: 999px;
  background: rgba(7, 13, 28, 0.64);
  border: 1px solid rgba(148, 163, 184, 0.42);
  color: rgba(255, 255, 255, 0.98);
  font-family:
    "Sora",
    "Manrope",
    -apple-system,
    BlinkMacSystemFont,
    "SF Pro Display",
    "Segoe UI",
    "Roboto",
    "Helvetica Neue",
    Arial,
    sans-serif;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.25;
  letter-spacing: -0.004em;
  text-shadow:
    0 1px 2px rgba(0, 0, 0, 0.52),
    0 0 7px rgba(0, 0, 0, 0.38);
  white-space: nowrap;
  user-select: none;
  opacity: 0.9;
}

.aglit-screen-overlay-badge-icon {
  width: 15px;
  height: 15px;
  min-width: 15px;
  object-fit: contain;
  display: inline-block;
  filter: drop-shadow(0 1px 1px rgba(0, 0, 0, 0.35));
}

.aglit-screen-overlay-badge-label {
  display: inline-block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.aglit-screen-overlay-cursor {
  position: fixed;
  width: 20px;
  height: 28px;
  transform: translate(-2px, -2px);
  opacity: 0.98;
  z-index: 2147483648;
  pointer-events: none;
}

.aglit-screen-overlay-cursor-shape {
  position: absolute;
  inset: 0;
  clip-path: polygon(0 0, 0 92%, 26% 72%, 40% 100%, 56% 92%, 43% 66%, 76% 66%);
  background:
    radial-gradient(circle at 24% 18%, rgba(191, 219, 254, 0.62) 0%, rgba(191, 219, 254, 0) 42%),
    linear-gradient(172deg, rgba(10, 28, 70, 0.98) 0%, rgba(20, 63, 170, 0.96) 52%, rgba(56, 116, 228, 0.94) 100%);
  border: 1px solid rgba(191, 219, 254, 0.82);
  box-shadow:
    0 0 0 1px rgba(15, 23, 42, 0.62),
    0 0 10px rgba(59, 130, 246, 0.68),
    0 0 22px rgba(37, 99, 235, 0.5);
}

.aglit-screen-overlay-cursor-glow {
  position: absolute;
  width: 16px;
  height: 16px;
  left: -7px;
  top: -7px;
  border-radius: 999px;
  background: radial-gradient(circle, rgba(59, 130, 246, 0.58) 0%, rgba(37, 99, 235, 0.26) 58%, rgba(15, 23, 42, 0) 100%);
  filter: blur(2.5px);
}

.aglit-screen-overlay-click-pulse {
  position: fixed;
  width: 26px;
  height: 26px;
  transform: translate(-50%, -50%) scale(0.4);
  border-radius: 999px;
  border: 2px solid rgba(96, 165, 250, 0.92);
  background: radial-gradient(circle, rgba(96, 165, 250, 0.26) 0%, rgba(37, 99, 235, 0.12) 72%);
  box-shadow: 0 0 18px rgba(59, 130, 246, 0.75);
  pointer-events: none;
  animation: aglit-screen-overlay-click-wave 520ms cubic-bezier(0.2, 0.86, 0.28, 1) forwards;
  z-index: 2147483647;
}

@keyframes aglit-screen-overlay-sweep {
  0% {
    --aglit-ring-angle: 0deg;
  }
  100% {
    --aglit-ring-angle: 360deg;
  }
}

@keyframes aglit-screen-overlay-breathe {
  0% {
    opacity: 0.78;
  }
  50% {
    opacity: 1;
  }
  100% {
    opacity: 0.78;
  }
}

@keyframes aglit-screen-overlay-pulse {
  0% {
    opacity: 0.75;
  }
  50% {
    opacity: 1;
  }
  100% {
    opacity: 0.75;
  }
}

@keyframes aglit-screen-overlay-click-wave {
  0% {
    opacity: 1;
    transform: translate(-50%, -50%) scale(0.35);
  }
  100% {
    opacity: 0;
    transform: translate(-50%, -50%) scale(2.35);
  }
}
`;

export function ScreenOverlayApp() {
  const [borders, setBorders] = useState<ActiveBorder[]>([]);
  const [overlayState, setOverlayState] = useState<ScreenOverlayState | null>(null);
  const [renderCursorPosition, setRenderCursorPosition] = useState<CursorPosition | null>(null);
  const [clickPulses, setClickPulses] = useState<ClickPulse[]>([]);
  const targetCursorRef = useRef<CursorPosition | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const badgeIconSrc = getAssetPath('favicon.png');

  // Add a new border
  const addBorder = useCallback((bounds: BorderBounds) => {
    const id = `border-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const duration = bounds.duration || 3000;

    setBorders(prev => [
      ...prev,
      {
        ...bounds,
        id,
        createdAt: Date.now(),
      },
    ]);

    // Auto-remove after duration
    setTimeout(() => {
      setBorders(prev => prev.filter(b => b.id !== id));
    }, duration);
  }, []);

  // Clear all borders
  const clearAllBorders = useCallback(() => {
    setBorders([]);
  }, []);

  const spawnClickPulse = useCallback((position: CursorPosition) => {
    const id = `click-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setClickPulses(prev => [...prev, { ...position, id }]);
    setTimeout(() => {
      setClickPulses(prev => prev.filter(pulse => pulse.id !== id));
    }, 650);
  }, []);

  useEffect(() => {
    const step = () => {
      const target = targetCursorRef.current;
      if (!target) {
        animationFrameRef.current = window.requestAnimationFrame(step);
        return;
      }

      setRenderCursorPosition(prev => {
        if (!prev) {
          return { ...target };
        }

        const dx = target.x - prev.x;
        const dy = target.y - prev.y;
        const distance = Math.hypot(dx, dy);
        if (distance < 0.35) {
          return { ...target };
        }

        const smoothing = distance > 180 ? 0.2 : distance > 80 ? 0.16 : 0.12;
        return {
          x: prev.x + dx * smoothing,
          y: prev.y + dy * smoothing,
        };
      });

      animationFrameRef.current = window.requestAnimationFrame(step);
    };

    animationFrameRef.current = window.requestAnimationFrame(step);
    return () => {
      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current);
      }
    };
  }, []);

  // Listen for IPC events
  useEffect(() => {
    const api = window.screenOverlayAPI;
    if (!api) {
      console.error('[ScreenOverlay] API not available');
      return;
    }

    void api
      .getState()
      .then(initialState => {
        setOverlayState(initialState);
      })
      .catch(error => {
        console.warn('[ScreenOverlay] Failed to read initial state:', error);
      });

    const unsubSetState = api.onSetState(nextState => {
      console.info('[ScreenOverlay] Received state', nextState);
      setOverlayState(nextState);
    });

    const unsubClearState = api.onClearState(() => {
      console.info('[ScreenOverlay] Cleared state');
      setOverlayState(null);
    });

    const unsubDraw = api.onDrawBorder(bounds => {
      console.log('[ScreenOverlay] Draw border:', bounds);
      addBorder(bounds);
    });

    const unsubClear = api.onClearBorders(() => {
      console.log('[ScreenOverlay] Clear all borders');
      clearAllBorders();
    });

    const unsubMoveCursor = api.onCursorMove(position => {
      targetCursorRef.current = position;
      setRenderCursorPosition(prev => prev ?? position);
    });

    const unsubClickCursor = api.onCursorClick(position => {
      targetCursorRef.current = position;
      setRenderCursorPosition(prev => prev ?? position);
      spawnClickPulse(position);
    });

    return () => {
      unsubSetState();
      unsubClearState();
      unsubDraw();
      unsubClear();
      unsubMoveCursor();
      unsubClickCursor();
    };
  }, [addBorder, clearAllBorders, spawnClickPulse]);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        pointerEvents: 'none',
        background: 'transparent',
      }}
    >
      <style>{SCREEN_OVERLAY_STYLE_TEXT}</style>
      {overlayState ? (
        <div className="aglit-screen-overlay-root aglit-screen-overlay-visible">
          <div className="aglit-screen-overlay-frame" />
          <div className="aglit-screen-overlay-badge">
            <img className="aglit-screen-overlay-badge-icon" src={badgeIconSrc} alt="Aglit" />
            <span className="aglit-screen-overlay-badge-label">{overlayState.label}</span>
          </div>
        </div>
      ) : null}
      {borders.map(border => (
        <ElementBorder
          key={border.id}
          x={border.x}
          y={border.y}
          width={border.width}
          height={border.height}
          action={border.action}
          toolName={border.toolName}
        />
      ))}
      {renderCursorPosition ? (
        <div
          className="aglit-screen-overlay-cursor"
          style={{ left: `${renderCursorPosition.x}px`, top: `${renderCursorPosition.y}px` }}
        >
          <div className="aglit-screen-overlay-cursor-glow" />
          <div className="aglit-screen-overlay-cursor-shape" />
        </div>
      ) : null}
      {clickPulses.map(pulse => (
        <div
          key={pulse.id}
          className="aglit-screen-overlay-click-pulse"
          style={{ left: `${pulse.x}px`, top: `${pulse.y}px` }}
        />
      ))}
    </div>
  );
}
