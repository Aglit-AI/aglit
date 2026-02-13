import type React from 'react';

export type AvatarAction =
  | 'emotion'
  | 'animation'
  | 'speak'
  | 'speak_text' // Early text update - shows text before TTS completes
  | 'walk_to'
  | 'look_at'
  | 'custom'
  | 'set_background'
  | 'set_lighting'
  | 'spawn_object'
  | 'remove_object'
  | 'modify_material'
  | 'mimic';

export type AvatarEmotion =
  | 'neutral'
  | 'happy'
  | 'sad'
  | 'angry'
  | 'surprised'
  | 'thinking'
  | 'confused';

export type AvatarAnimation =
  | 'idle'
  | 'walk'
  | 'walking'
  | 'jump'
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

export const DEFAULT_AVATAR_EMOTIONS: ReadonlyArray<AvatarEmotion> = [
  'neutral',
  'happy',
  'sad',
  'angry',
  'surprised',
  'thinking',
  'confused',
];

export const DEFAULT_AVATAR_ACTIONS: ReadonlyArray<AvatarAnimation> = [
  'idle',
  'greeting',
  'wave',
  'jump',
  'nod',
  'head_nod_yes',
  'shake_head',
  'shake_head_no',
  'arm_stretching',
  'neck_stretching',
  'thinking',
  'dance',
  'celebrate',
  'listening',
  'typing',
  'walk',
  'walking',
  'running',
];

export interface BackgroundConfig {
  type: 'color' | 'image';
  color?: string;
  imageUrl?: string;
}

export interface LightingConfig {
  ambient?: {
    color?: string;
    intensity?: number;
  };
  directional?: {
    color?: string;
    intensity?: number;
    position?: { x: number; y: number; z: number };
  };
}

export interface SpawnedObject {
  id: string;
  type: 'box' | 'sphere' | 'cylinder' | 'plane' | 'model';
  modelUrl?: string;
  position?: { x: number; y: number; z: number };
  scale?: { x: number; y: number; z: number };
  rotation?: { x: number; y: number; z: number };
  color?: string;
  texture?: string;
}

export interface MaterialModification {
  meshPattern: string;
  color?: string;
  opacity?: number;
  metalness?: number;
  roughness?: number;
}

export interface MotionFrame {
  t: number;
  face?: Record<string, number>;
  pose?: Record<string, [number, number, number, number]>;
  leftHand?: Record<string, [number, number, number, number]>;
  rightHand?: Record<string, [number, number, number, number]>;
}

export interface MotionRecording {
  id: string;
  name: string;
  fps: number;
  duration: number;
  frameCount: number;
  createdAt: string;
  agentId: string;
  tracks: {
    face: boolean;
    pose: boolean;
    hands: boolean;
  };
  frames: MotionFrame[];
}

export interface MimicRequest {
  streamId: string;
  recordingId?: string;
  facingMode: 'user' | 'environment';
  trackFace: boolean;
  trackPose: boolean;
  trackHands: boolean;
}

/** Animation marker from TTS response (action namespace) */
export interface AvatarTTSAnimation {
  name: string;
  time: number;
  loop?: boolean;
  durationMs?: number;
}

/** Emotion marker from TTS response (emotion namespace) */
export interface AvatarTTSEmotion {
  name: string;
  position: number;
  intensity?: number;
}

/** Phoneme timing for lip sync */
export interface AvatarTTSPhoneme {
  /** IPA phoneme (e.g., "ə", "oʊ", "h") */
  phoneme: string;
  /** Start time in seconds */
  start: number;
  /** End time in seconds */
  end: number;
}

export interface AvatarActionEvent {
  type: 'avatar_action';
  payload: {
    action: AvatarAction;
    emotion?: AvatarEmotion;
    animation?: AvatarAnimation;
    text?: string;
    target?: { x: number; y: number; z: number };
    blend_shapes?: Record<string, number>;
    duration?: number;
    background?: BackgroundConfig;
    lighting?: LightingConfig;
    object?: SpawnedObject;
    material?: MaterialModification;
    // TTS output for speak action (non-streaming)
    audioPath?: string;
    animations?: AvatarTTSAnimation[];
    emotions?: AvatarTTSEmotion[];
    phonemes?: AvatarTTSPhoneme[];
  };
  timestamp: number;
}

export interface SceneState {
  background: BackgroundConfig | null;
  lighting: LightingConfig | null;
  spawnedObjects: SpawnedObject[];
  materialModifications: MaterialModification[];
}

export type ComputerToolCategory = 'terminal' | 'browser' | 'desktop' | 'app';

export interface ToolExecutionAnimationState {
  isActive: boolean;
  category: ComputerToolCategory | null;
  phase: 'walking' | 'sitting' | 'typing' | 'standing' | null;
}

export interface AvatarMoveTarget {
  x: number;
  y: number;
  z: number;
}

export interface UseAvatarControllerResult {
  currentEmotion: AvatarEmotion;
  currentAnimation: AvatarAnimation;
  /** If true, the current animation should loop (best-effort; some animations are one-shots). */
  currentAnimationLoop: boolean;
  speakingText: string | null;
  isSpeaking: boolean;
  lookTarget: { x: number; y: number; z: number } | null;
  customBlendShapes: Record<string, number>;
  sceneState: SceneState;
  /** Optional click-to-move target for walking around the scene. */
  moveTarget: AvatarMoveTarget | null;
  toolExecutionState: ToolExecutionAnimationState;
  currentToolReason: string | null;
  /** Whether any tool is currently executing (for thought bubble display) */
  isAnyToolActive: boolean;
  /** Last tool activity timestamp in ms (for linger effect after tool completes) */
  lastToolActivity: number;
  mimicRequest: MimicRequest | null;
  isMimicking: boolean;
  mimicFrameRef: React.RefObject<MotionFrame | null>;
  playbackRecording: MotionRecording | null;
  handleAvatarEvent: (event: AvatarActionEvent) => void;
  setEmotion: (emotion: AvatarEmotion) => void;
  setAnimation: (animation: AvatarAnimation) => void;
  setAnimationWithLoop: (animation: AvatarAnimation, loop: boolean) => void;
  speak: (text: string) => void;
  stopSpeaking: () => void;
  setBackground: (config: BackgroundConfig) => void;
  setLighting: (config: LightingConfig) => void;
  spawnObject: (obj: SpawnedObject) => void;
  removeObject: (id: string) => void;
  modifyMaterial: (mod: MaterialModification) => void;
  applySceneState: (state: SceneState) => void;
  restoreSceneState: (persistedState: SceneState | null | undefined) => void;
  requestMoveTo: (target: AvatarMoveTarget) => void;
  clearMoveTarget: () => void;
  updateMimicFrame: (frame: MotionFrame) => void;
  stopMimic: () => void;
  onAnimationComplete: (animation: AvatarAnimation) => void;
}
