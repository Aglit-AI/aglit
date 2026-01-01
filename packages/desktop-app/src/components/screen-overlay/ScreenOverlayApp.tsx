/**
 * ScreenOverlayApp
 *
 * Transparent full-screen overlay for drawing borders around screen elements
 * that the AI is interacting with.
 */
import { useCallback, useEffect, useState } from 'react';

import { ElementBorder } from './ElementBorder';

// Types for the screen overlay API
declare global {
  interface Window {
    screenOverlayAPI?: {
      onDrawBorder: (callback: (bounds: BorderBounds) => void) => () => void;
      onClearBorders: (callback: () => void) => () => void;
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

interface ActiveBorder extends BorderBounds {
  id: string;
  createdAt: number;
}

export function ScreenOverlayApp() {
  const [borders, setBorders] = useState<ActiveBorder[]>([]);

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

  // Listen for IPC events
  useEffect(() => {
    const api = window.screenOverlayAPI;
    if (!api) {
      console.error('[ScreenOverlay] API not available');
      return;
    }

    const unsubDraw = api.onDrawBorder(bounds => {
      console.log('[ScreenOverlay] Draw border:', bounds);
      addBorder(bounds);
    });

    const unsubClear = api.onClearBorders(() => {
      console.log('[ScreenOverlay] Clear all borders');
      clearAllBorders();
    });

    return () => {
      unsubDraw();
      unsubClear();
    };
  }, [addBorder, clearAllBorders]);

  return (
    <div className="fixed inset-0 pointer-events-none">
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
    </div>
  );
}
