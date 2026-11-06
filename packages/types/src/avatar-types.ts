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
  employeeId: string;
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
    /** Optional agent/session-scoped proof image shown with spoken progress. */
    proofImageUrl?: string;
  };
  timestamp: number;
}
