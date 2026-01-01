/**
 * Preload script for Screen Overlay Window
 *
 * Exposes IPC methods for the screen overlay to receive border drawing commands.
 */

import { contextBridge, ipcRenderer } from 'electron';

// Types for screen overlay API
interface BorderBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  action?: 'view' | 'click' | 'type';
  toolName?: string;
  duration?: number;
}

// Expose screen overlay API to renderer
contextBridge.exposeInMainWorld('screenOverlayAPI', {
  // Listen for draw border commands
  onDrawBorder: (callback: (bounds: BorderBounds) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, bounds: BorderBounds) => {
      callback(bounds);
    };
    ipcRenderer.on('screen-overlay:draw-border', handler);
    return () => {
      ipcRenderer.removeListener('screen-overlay:draw-border', handler);
    };
  },

  // Listen for clear borders command
  onClearBorders: (callback: () => void) => {
    const handler = () => {
      callback();
    };
    ipcRenderer.on('screen-overlay:clear-borders', handler);
    return () => {
      ipcRenderer.removeListener('screen-overlay:clear-borders', handler);
    };
  },

  // Platform info
  platform: process.platform,
});

// Log when preload is ready
console.log('[ScreenOverlay Preload] Ready');
