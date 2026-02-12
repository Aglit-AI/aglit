import { getAssetPath } from '@/utils/assets';

import type React from 'react';
import { memo, useMemo } from 'react';

import { getAvatarScene, getDefaultAvatarScene } from '@aglit-ai/types';

import { type PhonemeScheduleEntry, VRMAvatar } from './VRMAvatar';
import type { MotionFrame, SceneState, SpawnedObject } from './useAvatarController';

type AvatarEmotion = 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'thinking' | 'confused';
type AvatarAnimation =
  | 'idle'
  | 'walk'
  | 'walking'
  | 'wave'
  | 'greeting'
  | 'nod'
  | 'head_nod_yes'
  | 'shake_head'
  | 'shake_head_no'
  | 'arm_stretching'
  | 'neck_stretching'
  | 'thinking'
  | 'dance'
  | 'celebrate'
  | 'listening'
  | 'typing'
  | 'running';

interface AvatarSceneProps {
  modelPath: string;
  emotion?: AvatarEmotion;
  animation?: AvatarAnimation;
  /** If true, try to loop the current animation even if it's normally a one-shot. */
  animationLoop?: boolean;
  isSpeaking?: boolean;
  audioLevel?: number;
  sceneState?: SceneState;
  sceneId?: string | null;
  /** Ref to current mimic frame data (updated at 30fps without triggering re-render) */
  mimicFrameRef?: React.RefObject<MotionFrame | null>;
  /** World-space look target for avatar eye gaze (p1_avatar action=look_at). */
  lookTarget?: { x: number; y: number; z: number } | null;
  /** Optional click-to-move target (walk avatar around in the scene). */
  moveTarget?: { x: number; y: number; z: number } | null;
  /** Phoneme schedule for lip sync (from TTS) */
  phonemeSchedule?: PhonemeScheduleEntry[];
  /** Audio start time for phoneme sync (from useVoicePlayback) */
  audioStartTime?: number | null;
  /** Called when user double-clicks the scene to request a move target. */
  onRequestMoveTo?: (target: { x: number; y: number; z: number }) => void;
  /** Called when the avatar reaches the current moveTarget. */
  onMoveComplete?: () => void;
  onLoad?: () => void;
  onError?: (error: Error) => void;
  onProgress?: (percent: number) => void;
  /** Called when a one-time animation (greeting, wave, etc.) finishes */
  onAnimationComplete?: (animation: AvatarAnimation) => void;
}

// IDs of objects that cannot be removed by the agent
export const PROTECTED_OBJECT_IDS = [
  'office-desk-top',
  'office-desk-leg-left',
  'office-desk-leg-right',
  'office-monitor',
  'office-monitor-screen',
  'office-keyboard',
  'office-lucas-mascot',
];

// Desk angle used for aligning walls
const DESK_ANGLE = Math.PI * 0.22; // ~40 degrees

const OFFICE_OBJECTS: SpawnedObject[] = [
  // Floor
  {
    id: 'office-floor',
    type: 'plane',
    position: { x: 0, y: 0, z: 0 },
    rotation: { x: -Math.PI / 2, y: 0, z: 0 },
    scale: { x: 6, y: 6, z: 6 },
    color: '#E6D3C2',
  },
  // Back wall - angled to align with desk, behind the monitor
  {
    id: 'office-back-wall',
    type: 'plane',
    position: { x: -0.8, y: 1.2, z: -1.2 },
    rotation: { x: 0, y: DESK_ANGLE, z: 0 },
    scale: { x: 3, y: 2.6, z: 1 },
    color: '#F5F0ED',
  },
  // Side wall - perpendicular to back wall
  {
    id: 'office-side-wall',
    type: 'plane',
    position: { x: -1.8, y: 1.2, z: 0.2 },
    rotation: { x: 0, y: DESK_ANGLE + Math.PI / 2, z: 0 },
    scale: { x: 3, y: 2.6, z: 1 },
    color: '#F5F0ED',
  },
  // Window behind monitor - showing park view
  {
    id: 'office-window-frame',
    type: 'box',
    position: { x: -0.7, y: 1.1, z: -1.15 },
    rotation: { x: 0, y: DESK_ANGLE, z: 0 },
    scale: { x: 1.1, y: 0.9, z: 0.06 },
    color: '#FFFFFF',
  },
  {
    id: 'office-window',
    type: 'box',
    position: { x: -0.7, y: 1.1, z: -1.12 },
    rotation: { x: 0, y: DESK_ANGLE, z: 0 },
    scale: { x: 1.0, y: 0.8, z: 0.04 },
    color: '#87CEEB', // Sky blue
  },
  // Desk at angle to avatar's left - rotated ~40 degrees so both face and screen visible
  // Avatar faces -Z, desk angled so monitor faces toward camera (front-right)
  {
    id: 'office-desk-top',
    type: 'box',
    position: { x: -0.47, y: 0.65, z: -0.55 },
    rotation: { x: 0, y: DESK_ANGLE, z: 0 },
    scale: { x: 0.82, y: 0.04, z: 0.34 },
    color: '#F3C6B1',
  },
  {
    id: 'office-desk-leg-left',
    type: 'box',
    position: { x: -0.82, y: 0.32, z: -0.4 },
    scale: { x: 0.05, y: 0.64, z: 0.05 },
    color: '#E5B49B',
  },
  {
    id: 'office-desk-leg-right',
    type: 'box',
    position: { x: -0.17, y: 0.32, z: -0.72 },
    scale: { x: 0.05, y: 0.64, z: 0.05 },
    color: '#E5B49B',
  },
  // Monitor on desk with stand - angled to face camera
  {
    id: 'office-monitor-stand-base',
    type: 'box',
    position: { x: -0.57, y: 0.68, z: -0.7 },
    rotation: { x: 0, y: DESK_ANGLE, z: 0 },
    scale: { x: 0.15, y: 0.02, z: 0.1 },
    color: '#2E2F38',
  },
  {
    id: 'office-monitor-stand-neck',
    type: 'box',
    position: { x: -0.57, y: 0.74, z: -0.7 },
    rotation: { x: 0, y: DESK_ANGLE, z: 0 },
    scale: { x: 0.03, y: 0.1, z: 0.03 },
    color: '#2E2F38',
  },
  {
    id: 'office-monitor',
    type: 'box',
    position: { x: -0.57, y: 0.9, z: -0.7 },
    rotation: { x: 0, y: DESK_ANGLE, z: 0 },
    scale: { x: 0.38, y: 0.23, z: 0.025 },
    color: '#2E2F38',
  },
  {
    id: 'office-monitor-screen',
    type: 'box',
    position: { x: -0.56, y: 0.9, z: -0.685 },
    rotation: { x: 0, y: DESK_ANGLE, z: 0 },
    scale: { x: 0.35, y: 0.2, z: 0.01 },
    color: '#1a1a2e', // Dark screen (off/standby)
  },
  // Keyboard on desk, angled with desk
  {
    id: 'office-keyboard',
    type: 'box',
    position: { x: -0.4, y: 0.68, z: -0.48 },
    rotation: { x: 0, y: DESK_ANGLE, z: 0 },
    scale: { x: 0.32, y: 0.015, z: 0.1 },
    color: '#F7F6F2',
  },
  // Lucas mascot on the desk (bundled VRM model rendered as a small figure)
  {
    id: 'office-lucas-mascot',
    type: 'model',
    modelUrl: getAssetPath('models/MINI.vrm'),
    position: { x: -0.26, y: 0.73, z: -0.62 },
    rotation: { x: 0, y: -0.5, z: 0 },
    scale: { x: 0.18, y: 0.18, z: 0.18 },
  },
  // Decorations - positioned on angled desk
  {
    id: 'office-plant-pot',
    type: 'cylinder',
    position: { x: -0.83, y: 0.73, z: -0.55 },
    scale: { x: 0.1, y: 0.15, z: 0.1 },
    color: '#C98474',
  },
  {
    id: 'office-plant-leaves',
    type: 'sphere',
    position: { x: -0.83, y: 0.88, z: -0.55 },
    scale: { x: 0.15, y: 0.15, z: 0.15 },
    color: '#8ED1A8',
  },
  {
    id: 'office-rug',
    type: 'plane',
    position: { x: 0, y: 0.01, z: 0.3 },
    rotation: { x: -Math.PI / 2, y: 0, z: 0 },
    scale: { x: 1.4, y: 1.0, z: 1 },
    color: '#FDE2F3',
  },
  // Rear decor behind avatar
  {
    id: 'office-rear-window-frame',
    type: 'box',
    position: { x: 0.1, y: 1.2, z: 1.35 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 1.0, y: 0.8, z: 0.06 },
    color: '#FFFFFF',
  },
  {
    id: 'office-rear-window',
    type: 'box',
    position: { x: 0.1, y: 1.2, z: 1.32 },
    rotation: { x: 0, y: 0, z: 0 },
    scale: { x: 0.9, y: 0.7, z: 0.04 },
    color: '#B9E6FF',
  },
  {
    id: 'office-bookshelf',
    type: 'box',
    position: { x: 1.2, y: 1.1, z: 1.2 },
    rotation: { x: 0, y: -0.1, z: 0 },
    scale: { x: 0.45, y: 1.6, z: 0.25 },
    color: '#D9B48F',
  },
  {
    id: 'office-door',
    type: 'box',
    position: { x: -1.2, y: 1.0, z: 1.25 },
    rotation: { x: 0, y: 0.08, z: 0 },
    scale: { x: 0.75, y: 1.9, z: 0.08 },
    color: '#E9E1D6',
  },
  {
    id: 'office-door-handle',
    type: 'sphere',
    position: { x: -0.95, y: 1.0, z: 1.28 },
    scale: { x: 0.05, y: 0.05, z: 0.05 },
    color: '#C9A96D',
  },
  {
    id: 'office-plant-rear-pot',
    type: 'cylinder',
    position: { x: 0.5, y: 0.4, z: 1.1 },
    scale: { x: 0.14, y: 0.25, z: 0.14 },
    color: '#C98474',
  },
  {
    id: 'office-plant-rear-leaves',
    type: 'sphere',
    position: { x: 0.5, y: 0.68, z: 1.1 },
    scale: { x: 0.25, y: 0.25, z: 0.25 },
    color: '#8ED1A8',
  },
];
const DEFAULT_SCENE: SceneState = {
  background: { type: 'color', color: '#F5F0ED' }, // Match wall color
  lighting: {
    ambient: { color: '#FFFFFF', intensity: 0.85 },
    directional: {
      color: '#FFFFFF',
      intensity: 1.1,
      position: { x: 1.4, y: 2.2, z: -1.6 },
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
  animationLoop = false,
  isSpeaking = false,
  audioLevel = 0,
  sceneState,
  sceneId,
  mimicFrameRef,
  lookTarget,
  moveTarget,
  phonemeSchedule,
  audioStartTime,
  onRequestMoveTo,
  onMoveComplete,
  onLoad,
  onError,
  onProgress,
  onAnimationComplete,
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
      animationLoop={animationLoop}
      isSpeaking={isSpeaking}
      audioLevel={audioLevel}
      sceneState={resolvedSceneState}
      lookTarget={lookTarget}
      moveTarget={moveTarget}
      mimicFrameRef={mimicFrameRef}
      phonemeSchedule={phonemeSchedule}
      audioStartTime={audioStartTime}
      onRequestMoveTo={onRequestMoveTo}
      onMoveComplete={onMoveComplete}
      onLoad={onLoad}
      onError={onError}
      onProgress={onProgress}
      onAnimationComplete={onAnimationComplete}
    />
  );
});

export default AvatarScene;
