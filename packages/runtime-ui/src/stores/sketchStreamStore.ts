import { create } from 'zustand';

import { crossWindowSync } from './crossWindowSync';

type SketchSceneState = {
  elements: readonly unknown[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
  updatedAt: number;
};

interface SketchStreamStoreState {
  scenes: Record<string, SketchSceneState>;
  getScene: (streamId: string) => SketchSceneState | null;
  updateScene: (
    streamId: string,
    scene: {
      elements: readonly unknown[];
      appState: Record<string, unknown>;
      files: Record<string, unknown>;
    }
  ) => void;
  clearScene: (streamId: string) => void;
}

export const useSketchStreamStore = create<SketchStreamStoreState>()(
  crossWindowSync<SketchStreamStoreState>('sketch-stream-store', {
    include: ['scenes'],
    debounceMs: 50,
  })((set, get) => ({
    scenes: {},

    getScene: streamId => {
      if (!streamId) {
        return null;
      }
      return get().scenes[streamId] ?? null;
    },

    updateScene: (streamId, scene) => {
      if (!streamId) {
        return;
      }
      set(state => ({
        scenes: {
          ...state.scenes,
          [streamId]: {
            elements: scene.elements,
            appState: scene.appState,
            files: scene.files,
            updatedAt: Date.now(),
          },
        },
      }));
    },

    clearScene: streamId => {
      if (!streamId) {
        return;
      }
      set(state => {
        const next = { ...state.scenes };
        delete next[streamId];
        return { scenes: next };
      });
    },
  }))
);
