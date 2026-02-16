/**
 * VRM Avatar Constants and Mappings
 * Extracted from VRMAvatar.tsx to reduce file size and improve reusability.
 */

// ==================== Types ====================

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

/** Phoneme timing for lip sync */
export interface PhonemeScheduleEntry {
  /** IPA phoneme (e.g., "e", "ou", "h") */
  phoneme: string;
  /** Start time in seconds from audio start */
  start: number;
  /** End time in seconds from audio start */
  end: number;
}

/** Animation refs for frequently changing values */
export interface AnimationRefs {
  isSpeaking: boolean;
  audioLevel: number;
  currentAnimation: AvatarAnimation;
  phonemeSchedule: PhonemeScheduleEntry[] | null;
  audioStartTime: number | null;
}

// ==================== Idle Pose Configuration ====================

/**
 * Idle pose bone rotations to get out of T-pose (in radians)
 * These rotate the arms down to a natural standing position
 */
export const IDLE_POSE: Record<string, { x?: number; y?: number; z?: number }> = {
  // Arms down at sides (rotate ~70 degrees from T-pose)
  leftUpperArm: { x: 0.08, z: 1.15 }, // Slightly forward + down
  rightUpperArm: { x: 0.08, z: -1.15 }, // Slightly forward + down (opposite)
  // Slight bend in elbows
  leftLowerArm: { y: 0.18, z: 0.05 },
  rightLowerArm: { y: -0.18, z: -0.05 },
  // Relax wrists inward
  leftHand: { y: 0.08, z: 0.04 },
  rightHand: { y: -0.08, z: -0.04 },
  // Slight natural spine curve
  spine: { x: 0.02 },
  chest: { x: -0.02 },
};

// ==================== Mixamo Bone Mapping ====================

/**
 * Mixamo bone name mapping to VRM humanoid names
 */
export const MIXAMO_VRM_RIG_MAP: Record<string, string> = {
  mixamorigHips: 'hips',
  mixamorigSpine: 'spine',
  mixamorigSpine1: 'chest',
  mixamorigSpine2: 'upperChest',
  mixamorigNeck: 'neck',
  mixamorigHead: 'head',
  mixamorigLeftShoulder: 'leftShoulder',
  mixamorigLeftArm: 'leftUpperArm',
  mixamorigLeftForeArm: 'leftLowerArm',
  mixamorigLeftHand: 'leftHand',
  mixamorigRightShoulder: 'rightShoulder',
  mixamorigRightArm: 'rightUpperArm',
  mixamorigRightForeArm: 'rightLowerArm',
  mixamorigRightHand: 'rightHand',
  mixamorigLeftUpLeg: 'leftUpperLeg',
  mixamorigLeftLeg: 'leftLowerLeg',
  mixamorigLeftFoot: 'leftFoot',
  mixamorigLeftToeBase: 'leftToes',
  mixamorigRightUpLeg: 'rightUpperLeg',
  mixamorigRightLeg: 'rightLowerLeg',
  mixamorigRightFoot: 'rightFoot',
  mixamorigRightToeBase: 'rightToes',
};

// ==================== Animation Files ====================

/**
 * Animation file paths (relative to public folder, without leading slash for getAssetPath)
 * Note: 'idle' is NOT included here - we use procedural idle pose instead for consistency
 */
export const ANIMATION_FILES: Record<string, string> = {
  walk: 'models/walking.fbx',
  walking: 'models/walking.fbx',
  jump: 'models/jump.fbx',
  greeting: 'models/greeting.fbx',
  wave: 'models/greeting.fbx',
  dance: 'models/samba_dancing.fbx',
  celebrate: 'models/samba_dancing.fbx', // Same as dance
  nod: 'models/head_nod_yes.fbx',
  head_nod_yes: 'models/head_nod_yes.fbx',
  shake_head: 'models/shake_head_no.fbx',
  shake_head_no: 'models/shake_head_no.fbx',
  arm_stretching: 'models/arm_stretching.fbx',
  neck_stretching: 'models/neck_stretching.fbx',
  running: 'models/running.fbx',
  typing: 'models/typing.fbx',
  thinking: 'models/thinking.fbx',
  listening: 'models/listening.fbx', // Attentive pose while actively listening to user
};

/**
 * Animations that should play once (not loop)
 */
export const ONE_TIME_ANIMATIONS = [
  'greeting',
  'wave',
  'jump',
  'nod',
  'head_nod_yes',
  'shake_head',
  'shake_head_no',
  'dance',
  'celebrate',
  'arm_stretching',
  'neck_stretching',
] as const;

/**
 * Hold animations play once and hold at the final pose (don't return to idle)
 * Used for poses that should persist while a condition is true (e.g., thinking while waiting)
 */
export const HOLD_ANIMATIONS = ['thinking', 'listening'] as const;

// ==================== Emotion Mappings ====================

/**
 * Emotion to expression mapping (v3 API uses lowercase expression names)
 */
export const EMOTION_BLEND_SHAPES: Record<AvatarEmotion, Record<string, number>> = {
  neutral: {},
  happy: { happy: 0.7, aa: 0.3 },
  sad: { sad: 0.8 },
  angry: { angry: 0.8 },
  surprised: { surprised: 0.5, aa: 0.4 },
  thinking: { blink: 0.3 },
  confused: { blink: 0.2, oh: 0.3 },
};

// ==================== Viseme Mappings ====================

/**
 * VRM 1.0 viseme names: aa, ih, ou, ee, oh
 */
export const VISEMES_V1 = ['aa', 'ih', 'ou', 'ee', 'oh'] as const;

/**
 * VRM 0.0 preset viseme names (most common)
 */
export const VISEMES_V0_PRESET = ['a', 'i', 'u', 'e', 'o'] as const;

/**
 * VRM 0.0 display viseme names (rarely used for access)
 */
export const VISEMES_V0_NAME = ['A', 'I', 'U', 'E', 'O'] as const;

export type CanonicalViseme = 'aa' | 'ih' | 'ou' | 'ee' | 'oh';

export const CANONICAL_VISEMES: CanonicalViseme[] = ['aa', 'ih', 'ou', 'ee', 'oh'];

export const CANONICAL_VISEME_CANDIDATES: Record<CanonicalViseme, string[]> = {
  aa: ['aa', 'a', 'A', 'Fcl_MTH_A'],
  ih: ['ih', 'i', 'I', 'Fcl_MTH_I'],
  ou: ['ou', 'u', 'U', 'Fcl_MTH_U'],
  ee: ['ee', 'e', 'E', 'Fcl_MTH_E'],
  oh: ['oh', 'o', 'O', 'Fcl_MTH_O'],
};

export const ALL_VISEME_EXPRESSION_NAMES = Array.from(
  new Set([
    ...VISEMES_V1,
    ...VISEMES_V0_PRESET,
    ...VISEMES_V0_NAME,
    ...Object.values(CANONICAL_VISEME_CANDIDATES).flat(),
  ])
);

/**
 * Mapping from our viseme names to VRM 1.0 expression names
 */
export const VISEME_TO_V1: Record<string, string> = {
  aa: 'aa',
  ih: 'ih',
  ou: 'ou',
  ee: 'ee',
  oh: 'oh',
};

/**
 * Mapping from our viseme names to VRM 0.0 preset names
 */
export const VISEME_TO_V0_PRESET: Record<string, string> = {
  aa: 'Fcl_MTH_A',
  ih: 'Fcl_MTH_I',
  ou: 'Fcl_MTH_U',
  ee: 'Fcl_MTH_E',
  oh: 'Fcl_MTH_O',
};

/**
 * Mapping from our viseme names to VRM 0.0 display names
 */
export const VISEME_TO_V0_NAME: Record<string, string> = {
  aa: 'A',
  ih: 'I',
  ou: 'U',
  ee: 'E',
  oh: 'O',
};

// ==================== IPA Phoneme to Viseme Mapping ====================

/**
 * IPA phoneme to VRM viseme mapping for phoneme-timed lip sync
 * Maps IPA symbols to the nearest VRM viseme shape
 */
export const IPA_TO_VISEME: Record<string, string> = {
  // Open vowels -> 'aa' (wide open mouth)
  '\u0251': 'aa', // ɑ
  '\u00e6': 'aa', // æ
  '\u028c': 'aa', // ʌ
  a: 'aa',
  '\u0250': 'aa', // ɐ

  // Schwa and reduced vowels -> 'aa' (relaxed, slightly open)
  '\u0259': 'aa', // ə
  '\u025c': 'aa', // ɜ
  '\u025a': 'aa', // ɚ
  '\u025d': 'aa', // ɝ

  // Rounded back vowels -> 'oh' (rounded lips)
  '\u0254': 'oh', // ɔ
  o: 'oh',
  '\u0252': 'oh', // ɒ

  // Front vowels -> 'ee' (spread lips)
  i: 'ee',
  e: 'ee',
  '\u025b': 'ee', // ɛ
  '\u026a': 'ih', // ɪ

  // Back rounded vowels -> 'ou' (rounded, protruded)
  u: 'ou',
  '\u028a': 'ou', // ʊ
  '\u0275': 'ou', // ɵ
  '\u0289': 'ou', // ʉ

  // Mid vowels
  '\u0258': 'ih', // ɘ
  '\u0264': 'ih', // ɤ
  '\u00f8': 'oh', // ø
  '\u0153': 'oh', // œ
  y: 'ou',
  '\u028f': 'ou', // ʏ

  // Diphthongs (use the most prominent vowel)
  'a\u026a': 'aa', // aɪ
  'a\u028a': 'aa', // aʊ
  'e\u026a': 'ee', // eɪ
  'o\u028a': 'oh', // oʊ
  '\u0254\u026a': 'oh', // ɔɪ
  '\u026a\u0259': 'ih', // ɪə
  'e\u0259': 'ee', // eə
  '\u028a\u0259': 'ou', // ʊə
  'a\u026a\u0259': 'aa', // aɪə
  'a\u028a\u0259': 'aa', // aʊə

  // Bilabial consonants -> 'closed' / minimal (lips together)
  p: 'ih',
  b: 'ih',
  m: 'ih',

  // Labiodental consonants -> slight open (teeth on lip)
  f: 'ih',
  v: 'ih',

  // Dental consonants
  '\u03b8': 'ih', // θ
  '\u00f0': 'ih', // ð

  // Alveolar consonants
  t: 'ih',
  d: 'ih',
  n: 'ih',
  s: 'ih',
  z: 'ih',
  l: 'ih',
  '\u027e': 'ih', // ɾ

  // Postalveolar consonants
  '\u0283': 'ou', // ʃ
  '\u0292': 'ou', // ʒ
  't\u0283': 'ou', // tʃ
  'd\u0292': 'ou', // dʒ

  // Retroflex
  '\u0279': 'ih', // ɹ
  '\u027b': 'ih', // ɻ

  // Velar consonants
  k: 'ih',
  g: 'ih',
  '\u014b': 'ih', // ŋ

  // Glottal
  h: 'aa',
  '\u0294': 'ih', // ʔ

  // Approximants
  w: 'ou',
  j: 'ee',
  '\u0265': 'ou', // ɥ

  // Japanese/Korean-specific (for multi-language support)
  '\u026f': 'ou', // ɯ
  '\u0270': 'ih', // ɰ

  // Chinese-specific tones (ignored, just map the vowels)
  '\u00fc': 'ou', // ü

  // Default fallback
  O: 'oh', // Misaki outputs uppercase O sometimes
};

// ==================== Face Blendshape Mapping ====================

/**
 * Map common ARKit blendshapes to VRM expressions
 */
export const FACE_SHAPE_MAP: Record<string, string> = {
  eyeBlinkLeft: 'blinkLeft',
  eyeBlinkRight: 'blinkRight',
  jawOpen: 'aa',
  mouthSmileLeft: 'happy',
  mouthSmileRight: 'happy',
  mouthFunnel: 'oh',
  mouthPucker: 'ou',
  browDownLeft: 'angry',
  browDownRight: 'angry',
};
