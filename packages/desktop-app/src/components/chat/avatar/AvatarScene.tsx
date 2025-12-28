import { memo, useMemo } from 'react';

import { getAvatarScene, getDefaultAvatarScene } from '@aglit-ai/types';

import { VRMAvatar } from './VRMAvatar';
import type { SceneState, SpawnedObject } from './useAvatarController';

type AvatarEmotion = 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'thinking' | 'confused';
type AvatarAnimation =
  | 'idle'
  | 'walk'
  | 'walking'
  | 'wave'
  | 'greeting'
  | 'nod'
  | 'shake_head'
  | 'thinking'
  | 'celebrate'
  | 'listening'
  | 'typing'
  | 'sit_to_type'
  | 'type_to_sit'
  | 'running';

interface AvatarSceneProps {
  modelPath: string;
  emotion?: AvatarEmotion;
  animation?: AvatarAnimation;
  isSpeaking?: boolean;
  audioLevel?: number;
  sceneState?: SceneState;
  sceneId?: string | null;
  onLoad?: () => void;
  onError?: (error: Error) => void;
  onProgress?: (percent: number) => void;
}

const OFFICE_OBJECTS: SpawnedObject[] = [
  {
    id: 'office-floor',
    type: 'plane',
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: -Math.PI / 2, y: 0, z: 0 },
    scale: { x: 6, y: 6, z: 6 },
    color: '#E6D3C2',
  },
  {
    id: 'office-back-wall',
    type: 'plane',
    position: { x: 0, y: 1.2, z: -2.2 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 6, y: 2.6, z: 1 },
    color: '#F8E7F0',
  },
  {
    id: 'office-side-wall',
    type: 'plane',
    position: { x: -2.4, y: 1.2, z: 0 },
    rotation: { x: 0, y: Math.PI / 2, z: 0 },
    scale: { x: 4.4, y: 2.6, z: 1 },
    color: '#F1F7FF',
  },
  {
    id: 'office-window',
    type: 'box',
    position: { x: -1.4, y: 1.5, z: -2.1 },
    scale: { x: 1.2, y: 0.8, z: 0.05 },
    color: '#BDE3FF',
  },
  {
    id: 'office-window-frame',
    type: 'box',
    position: { x: -1.4, y: 1.5, z: -2.12 },
    scale: { x: 1.3, y: 0.9, z: 0.05 },
    color: '#FFFFFF',
  },
  {
    id: 'office-desk-top',
    type: 'box',
    position: { x: 0.6, y: 0.55, z: -0.6 },
    scale: { x: 1.4, y: 0.08, z: 0.6 },
    color: '#F3C6B1',
  },
  {
    id: 'office-desk-leg-left',
    type: 'box',
    position: { x: 0.05, y: 0.25, z: -0.6 },
    scale: { x: 0.08, y: 0.5, z: 0.08 },
    color: '#E5B49B',
  },
  {
    id: 'office-desk-leg-right',
    type: 'box',
    position: { x: 1.15, y: 0.25, z: -0.6 },
    scale: { x: 0.08, y: 0.5, z: 0.08 },
    color: '#E5B49B',
  },
  {
    id: 'office-chair-seat',
    type: 'box',
    position: { x: -0.4, y: 0.38, z: 0.4 },
    scale: { x: 0.5, y: 0.08, z: 0.5 },
    color: '#AFCBF7',
  },
  {
    id: 'office-chair-back',
    type: 'box',
    position: { x: -0.4, y: 0.56, z: 0.6 },
    scale: { x: 0.5, y: 0.38, z: 0.08 },
    color: '#9DBDEF',
  },
  {
    id: 'office-chair-leg',
    type: 'cylinder',
    position: { x: -0.4, y: 0.2, z: 0.4 },
    scale: { x: 0.1, y: 0.4, z: 0.1 },
    color: '#6B6F77',
  },
  {
    id: 'office-monitor',
    type: 'box',
    position: { x: 0.9, y: 0.8, z: -0.6 },
    scale: { x: 0.5, y: 0.3, z: 0.05 },
    color: '#2E2F38',
  },
  {
    id: 'office-monitor-glow',
    type: 'box',
    position: { x: 0.9, y: 0.8, z: -0.58 },
    scale: { x: 0.45, y: 0.26, z: 0.01 },
    color: '#B7F0FF',
  },
  {
    id: 'office-keyboard',
    type: 'box',
    position: { x: 0.7, y: 0.62, z: -0.4 },
    scale: { x: 0.5, y: 0.04, z: 0.2 },
    color: '#F7F6F2',
  },
  {
    id: 'office-lamp-stand',
    type: 'cylinder',
    position: { x: 1.25, y: 0.8, z: -0.4 },
    scale: { x: 0.05, y: 0.5, z: 0.05 },
    color: '#FFB7B2',
  },
  {
    id: 'office-lamp-head',
    type: 'sphere',
    position: { x: 1.25, y: 1.05, z: -0.4 },
    scale: { x: 0.12, y: 0.12, z: 0.12 },
    color: '#FFF0C7',
  },
  {
    id: 'office-plant-pot',
    type: 'cylinder',
    position: { x: -1.1, y: 0.25, z: -0.8 },
    scale: { x: 0.18, y: 0.25, z: 0.18 },
    color: '#C98474',
  },
  {
    id: 'office-plant-leaves',
    type: 'sphere',
    position: { x: -1.1, y: 0.55, z: -0.8 },
    scale: { x: 0.3, y: 0.3, z: 0.3 },
    color: '#8ED1A8',
  },
  {
    id: 'office-rug',
    type: 'plane',
    position: { x: -0.2, y: 0.01, z: 0.6 },
    rotation: { x: -Math.PI / 2, y: 0, z: 0 },
    scale: { x: 1.6, y: 1.2, z: 1 },
    color: '#FDE2F3',
  },
];

const DEFAULT_SCENE: SceneState = {
  background: { type: 'color', color: '#CFE7FF' },
  lighting: {
    ambient: { color: '#FFFFFF', intensity: 0.8 },
    directional: {
      color: '#FFFFFF',
      intensity: 1.0,
      position: { x: 1, y: 2, z: 1 },
    },
  },
  spawnedObjects: OFFICE_OBJECTS,
  materialModifications: [],
};

const EMPTY_SCENE: SceneState = {
  background: null,
  lighting: null,
  spawnedObjects: [],
  materialModifications: [],
};

const SCENE_PRESETS: Record<string, SceneState> = {
  'office-anime': DEFAULT_SCENE,
};

export const AvatarScene = memo(function AvatarScene({
  modelPath,
  emotion = 'neutral',
  animation = 'idle',
  isSpeaking = false,
  audioLevel = 0,
  sceneState,
  sceneId,
  onLoad,
  onError,
  onProgress,
}: AvatarSceneProps) {
  const resolvedSceneState = useMemo<SceneState>(() => {
    const incoming = sceneState ?? EMPTY_SCENE;
    const resolvedScene =
      (sceneId ? getAvatarScene(sceneId)?.id : null) ?? getDefaultAvatarScene().id;
    const preset = SCENE_PRESETS[resolvedScene] ?? DEFAULT_SCENE;
    const mergedObjects = new Map<string, SpawnedObject>();

    preset.spawnedObjects.forEach(obj => mergedObjects.set(obj.id, obj));
    incoming.spawnedObjects.forEach(obj => mergedObjects.set(obj.id, obj));

    return {
      background: incoming.background ?? preset.background,
      lighting: incoming.lighting ?? preset.lighting,
      spawnedObjects: Array.from(mergedObjects.values()),
      materialModifications: incoming.materialModifications.length
        ? incoming.materialModifications
        : preset.materialModifications,
    };
  }, [sceneId, sceneState]);

  return (
    <VRMAvatar
      modelPath={modelPath}
      emotion={emotion}
      animation={animation}
      isSpeaking={isSpeaking}
      audioLevel={audioLevel}
      sceneState={resolvedSceneState}
      onLoad={onLoad}
      onError={onError}
      onProgress={onProgress}
    />
  );
});

export default AvatarScene;
