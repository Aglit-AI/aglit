/**
 * Preload script for Screen Overlay Window
 *
 * Exposes IPC methods for the screen overlay to receive border drawing commands.
 */

import { contextBridge, ipcRenderer } from 'electron';

import type { ScreenOverlayState } from '../shared/native/screen-overlay';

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

interface CursorPosition {
  x: number;
  y: number;
  durationMs?: number;
}

// Expose screen overlay API to renderer
contextBridge.exposeInMainWorld('screenOverlayAPI', {
  getState: (): Promise<ScreenOverlayState | null> =>
    ipcRenderer.invoke('screen-overlay:get-state'),

  onSetState: (callback: (state: ScreenOverlayState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, nextState: ScreenOverlayState) => {
      callback(nextState);
    };
    ipcRenderer.on('screen-overlay:set-state', handler);
    return () => {
      ipcRenderer.removeListener('screen-overlay:set-state', handler);
    };
  },

  onClearState: (callback: () => void) => {
    const handler = () => {
      callback();
    };
    ipcRenderer.on('screen-overlay:clear-state', handler);
    return () => {
      ipcRenderer.removeListener('screen-overlay:clear-state', handler);
    };
  },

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

  onCursorMove: (callback: (position: CursorPosition) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, position: CursorPosition) => {
      callback(position);
    };
    ipcRenderer.on('screen-overlay:cursor-move', handler);
    return () => {
      ipcRenderer.removeListener('screen-overlay:cursor-move', handler);
    };
  },

  onCursorClick: (callback: (position: CursorPosition) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, position: CursorPosition) => {
      callback(position);
    };
    ipcRenderer.on('screen-overlay:cursor-click', handler);
    return () => {
      ipcRenderer.removeListener('screen-overlay:cursor-click', handler);
    };
  },

  // Platform info
  platform: process.platform,
});

// Log when preload is ready
console.log('[ScreenOverlay Preload] Ready');
