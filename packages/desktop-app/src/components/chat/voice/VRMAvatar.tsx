import { getAssetPath } from '@/utils/assets';

import { memo, useCallback, useEffect, useRef, useState } from 'react';

import { VRM, VRMHumanBoneName, VRMLoaderPlugin } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';

import {
  clearAnimationCache,
  getCachedAnimation,
  preloadAnimation,
  setCachedAnimation,
} from './animationCache';
import type { MotionFrame, SceneState } from './useAvatarController';

// Re-export animation cache functions for external use
export { preloadAnimation, getCachedAnimation, clearAnimationCache };

type AvatarEmotion = 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'thinking' | 'confused';
type AvatarAnimation =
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
  /** IPA phoneme (e.g., "ə", "oʊ", "h") */
  phoneme: string;
  /** Start time in seconds from audio start */
  start: number;
  /** End time in seconds from audio start */
  end: number;
}

interface VRMAvatarProps {
  modelPath: string;
  emotion?: AvatarEmotion;
  animation?: AvatarAnimation;
  /** If true, try to loop the current animation even if it's normally a one-shot. */
  animationLoop?: boolean;
  isSpeaking?: boolean;
  audioLevel?: number;
  sceneState?: SceneState;
  /** World-space look target for avatar eye gaze (p1_avatar action=look_at). */
  lookTarget?: { x: number; y: number; z: number } | null;
  /** Optional click-to-move target (walk avatar around in the scene). */
  moveTarget?: { x: number; y: number; z: number } | null;
  /** Ref to current mimic frame data (updated at 30fps without triggering re-render) */
  mimicFrameRef?: React.RefObject<MotionFrame | null>;
  /** Phoneme schedule for accurate lip sync (from TTS) */
  phonemeSchedule?: PhonemeScheduleEntry[];
  /** Timestamp when audio started playing (Date.now() value) */
  audioStartTime?: number | null;
  /** Called when user double-clicks the scene to request a move target. */
  onRequestMoveTo?: (target: { x: number; y: number; z: number }) => void;
  /** Called when the avatar reaches the current moveTarget. */
  onMoveComplete?: () => void;
  onLoad?: () => void;
  onError?: (error: Error) => void;
  /** Progress callback for loading (0-100) */
  onProgress?: (percent: number) => void;
  /** Called when a one-time animation (greeting, wave, etc.) finishes */
  onAnimationComplete?: (animation: AvatarAnimation) => void;
}

// Use refs for frequently changing values to avoid re-renders
interface AnimationRefs {
  isSpeaking: boolean;
  audioLevel: number;
  currentAnimation: AvatarAnimation;
  phonemeSchedule: PhonemeScheduleEntry[] | null;
  audioStartTime: number | null;
}

const AVATAR_BASE_ROTATION_Y = Math.PI / 4;
const AVATAR_BASE_POSITION_Z = 0.3;
const CAMERA_BASE_DISTANCE = 1.2;
const CAMERA_BASE_AZIMUTH = -2.364;
const CAMERA_BASE_POLAR = 1.5449;

const getCameraOffset = (distance: number) =>
  new THREE.Vector3().setFromSpherical(
    new THREE.Spherical(distance, CAMERA_BASE_POLAR, CAMERA_BASE_AZIMUTH)
  );

/**
 * Detect if we're in a mobile WebView where blob URLs may be restricted.
 * Called at runtime (not at patch time) to handle async flag injection.
 */
const isMobileWebView = (): boolean => {
  if (typeof window === 'undefined') return false;
  // Check for injected mobile client flag (set by mobile WebView bridge script)
  if ((window as any).__AGLIT_MOBILE_CLIENT__ === true) return true;
  // Check for ReactNativeWebView bridge
  const bridge = (window as any).ReactNativeWebView;
  if (typeof bridge?.postMessage === 'function') return true;
  // Check for client=mobile query param
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('client') === 'mobile') return true;
  } catch {
    // Ignore
  }
  return false;
};

// Blob URL registry for mobile WebView
const blobRegistry = new Map<string, Blob>();
let mobilePatchesApplied = false;

// ========== GLOBAL VRM CACHE ==========
// Cache loaded VRM models to avoid reloading on re-mount
interface CachedVRM {
  vrm: VRM;
  gltf: any;
  loadedAt: number;
}
const vrmCache = new Map<string, CachedVRM>();
const vrmLoadPromises = new Map<string, Promise<CachedVRM | null>>();

/**
 * Preload a VRM model into cache. Call this early (e.g., on app start) to
 * make avatar mode instant.
 *
 * Note: Animations are NOT preloaded here because they require the VRM
 * instance to properly convert Mixamo bone names to VRM bone names.
 * Animation caching happens in VRMAvatar after the VRM is loaded.
 */
export async function preloadVRM(modelPath: string): Promise<boolean> {
  if (vrmCache.has(modelPath)) {
    return true;
  }

  // Check if already loading
  const existingPromise = vrmLoadPromises.get(modelPath);
  if (existingPromise) {
    const result = await existingPromise;
    return result !== null;
  }

  const loadPromise = new Promise<CachedVRM | null>(resolve => {
    const loader = new GLTFLoader();
    loader.register(parser => new VRMLoaderPlugin(parser));

    loader.load(
      modelPath,
      gltf => {
        const vrm = gltf.userData.vrm as VRM | undefined;
        if (!vrm) {
          resolve(null);
          return;
        }

        vrm.scene.rotation.y = AVATAR_BASE_ROTATION_Y;
        vrm.scene.position.z = AVATAR_BASE_POSITION_Z;

        const cached: CachedVRM = { vrm, gltf, loadedAt: Date.now() };
        vrmCache.set(modelPath, cached);
        resolve(cached);
      },
      undefined,
      () => {
        resolve(null);
      }
    );
  });

  vrmLoadPromises.set(modelPath, loadPromise);
  const result = await loadPromise;
  vrmLoadPromises.delete(modelPath);

  return result !== null;
}

/**
 * Get cached VRM if available
 */
export function getCachedVRM(modelPath: string): CachedVRM | null {
  return vrmCache.get(modelPath) ?? null;
}

/**
 * Clear VRM cache (e.g., on memory pressure)
 */
export function clearVRMCache(): void {
  vrmCache.clear();
}

/**
 * Apply patches for mobile WebView to handle blob URLs.
 * GLTFLoader creates blob URLs for embedded textures which fail in WebView.
 *
 * Strategy:
 * 1. Disable createImageBitmap - forces GLTFLoader to use ImageLoader instead of ImageBitmapLoader
 * 2. Patch URL.createObjectURL to store blob references
 * 3. Patch ImageLoader to convert blob URLs to data URLs via FileReader
 */
function applyMobilePatchesOnce(): void {
  if (mobilePatchesApplied || !isMobileWebView()) return;
  mobilePatchesApplied = true;

  // 1. Disable createImageBitmap to force GLTFLoader to use ImageLoader
  if (typeof window !== 'undefined' && (window as any).createImageBitmap) {
    (window as any).createImageBitmap = undefined;
  }

  const origCreateObjectURL = URL.createObjectURL;
  const origRevokeObjectURL = URL.revokeObjectURL;
  const origImageLoaderLoad = THREE.ImageLoader.prototype.load;

  // 2. Intercept blob creation to store references
  URL.createObjectURL = function (obj: Blob | MediaSource): string {
    const url = origCreateObjectURL.call(URL, obj);
    if (obj instanceof Blob) {
      blobRegistry.set(url, obj);
    }
    return url;
  };

  URL.revokeObjectURL = function (url: string): void {
    blobRegistry.delete(url);
    origRevokeObjectURL.call(URL, url);
  };

  // 3. Intercept image loading to convert blob URLs to data URLs
  THREE.ImageLoader.prototype.load = function (
    url: string,
    onLoad?: (image: HTMLImageElement) => void,
    onProgress?: (event: ProgressEvent) => void,
    onError?: (err: unknown) => void
  ): HTMLImageElement {
    if (url.startsWith('blob:') && blobRegistry.has(url)) {
      const blob = blobRegistry.get(url)!;
      const img = document.createElement('img');

      const reader = new FileReader();
      reader.onload = () => {
        img.onload = () => onLoad?.(img);
        img.onerror = e => onError?.(e);
        img.src = reader.result as string;
      };
      reader.onerror = () => onError?.(new Error('FileReader failed'));
      reader.readAsDataURL(blob);

      return img;
    }
    return origImageLoaderLoad.call(this, url, onLoad, onProgress, onError);
  };
}

// Idle pose bone rotations to get out of T-pose (in radians)
// These rotate the arms down to a natural standing position
const IDLE_POSE: Record<string, { x?: number; y?: number; z?: number }> = {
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

// Mixamo bone name mapping to VRM humanoid names
const MIXAMO_VRM_RIG_MAP: Record<string, string> = {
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

// Animation file paths (relative to public folder, without leading slash for getAssetPath)
// Note: 'idle' is NOT included here - we use procedural idle pose instead for consistency
const ANIMATION_FILES: Record<string, string> = {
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
 * Get the full animation URL, applying remote access prefix if needed.
 */
function getAnimationUrl(animation: string): string | null {
  const relativePath = ANIMATION_FILES[animation];
  if (!relativePath) return null;
  return getAssetPath(relativePath);
}

/**
 * Convert Mixamo FBX animation to VRM-compatible animation clip
 */
function loadMixamoAnimation(fbxAsset: THREE.Group, vrm: VRM): THREE.AnimationClip | null {
  const clip =
    THREE.AnimationClip.findByName(fbxAsset.animations, 'mixamo.com') || fbxAsset.animations[0];
  if (!clip) return null;

  const tracks: THREE.KeyframeTrack[] = [];
  const restRotationInverse = new THREE.Quaternion();
  const parentRestWorldRotation = new THREE.Quaternion();
  const _quatA = new THREE.Quaternion();
  const isVrm0 = vrm.meta?.metaVersion !== '1';

  clip.tracks.forEach(track => {
    const trackSplitted = track.name.split('.');
    const mixamoRigName = trackSplitted[0];
    const vrmBoneName = MIXAMO_VRM_RIG_MAP[mixamoRigName];
    if (!vrmBoneName) return;

    const vrmBoneNode = vrm.humanoid?.getNormalizedBoneNode(vrmBoneName as VRMHumanBoneName);
    const vrmNodeName = vrmBoneNode?.name;
    const mixamoRigNode = fbxAsset.getObjectByName(mixamoRigName);

    if (!vrmNodeName || !mixamoRigNode) return;

    const propertyName = trackSplitted[1];

    // Rest pose rotations from Mixamo skeleton
    mixamoRigNode.getWorldQuaternion(restRotationInverse).invert();
    if (mixamoRigNode.parent) {
      mixamoRigNode.parent.getWorldQuaternion(parentRestWorldRotation);
    }

    if (track instanceof THREE.QuaternionKeyframeTrack) {
      const values = track.values.slice();
      for (let i = 0; i < values.length; i += 4) {
        _quatA.fromArray(values, i);
        _quatA.premultiply(parentRestWorldRotation).multiply(restRotationInverse);
        _quatA.toArray(values, i);
      }

      tracks.push(
        new THREE.QuaternionKeyframeTrack(
          `${vrmNodeName}.${propertyName}`,
          track.times,
          values.map((v, i) => (isVrm0 && i % 2 === 0 ? -v : v))
        )
      );
    } else if (track instanceof THREE.VectorKeyframeTrack) {
      // Skip position tracks entirely to prevent avatar from drifting
      // Only rotation animations are applied - avatar stays in place
      // This prevents the "sinking" issue where hips get pulled to wrong Y position
    }
  });

  return new THREE.AnimationClip('vrmAnimation', clip.duration, tracks);
}

// Emotion to expression mapping (v3 API uses lowercase expression names)
const EMOTION_BLEND_SHAPES: Record<AvatarEmotion, Record<string, number>> = {
  neutral: {},
  happy: { happy: 0.7, aa: 0.3 },
  sad: { sad: 0.8 },
  angry: { angry: 0.8 },
  surprised: { surprised: 0.5, aa: 0.4 },
  thinking: { blink: 0.3 },
  confused: { blink: 0.2, oh: 0.3 },
};

// Viseme mapping for lip sync
// VRM 1.0 uses: aa, ih, ou, ee, oh
// VRM 0.0 presetNames: a, i, u, e, o (lowercase single letters)
// VRM 0.0 display names: A, I, U, E, O (uppercase - rarely used for access)
// We'll try all variants and use whichever exists
const VISEMES_V1 = ['aa', 'ih', 'ou', 'ee', 'oh'];
const VISEMES_V0_PRESET = ['a', 'i', 'u', 'e', 'o']; // presetName (most common)
const VISEMES_V0_NAME = ['A', 'I', 'U', 'E', 'O']; // display name
type CanonicalViseme = 'aa' | 'ih' | 'ou' | 'ee' | 'oh';
const CANONICAL_VISEMES: CanonicalViseme[] = ['aa', 'ih', 'ou', 'ee', 'oh'];
const CANONICAL_VISEME_CANDIDATES: Record<CanonicalViseme, string[]> = {
  aa: ['aa', 'a', 'A', 'Fcl_MTH_A'],
  ih: ['ih', 'i', 'I', 'Fcl_MTH_I'],
  ou: ['ou', 'u', 'U', 'Fcl_MTH_U'],
  ee: ['ee', 'e', 'E', 'Fcl_MTH_E'],
  oh: ['oh', 'o', 'O', 'Fcl_MTH_O'],
};
const ALL_VISEME_EXPRESSION_NAMES = Array.from(
  new Set([
    ...VISEMES_V1,
    ...VISEMES_V0_PRESET,
    ...VISEMES_V0_NAME,
    ...Object.values(CANONICAL_VISEME_CANDIDATES).flat(),
  ])
);

// IPA phoneme to VRM viseme mapping for phoneme-timed lip sync
// Maps IPA symbols to the nearest VRM viseme shape
const IPA_TO_VISEME: Record<string, string> = {
  // Open vowels -> 'aa' (wide open mouth)
  ɑ: 'aa',
  æ: 'aa',
  ʌ: 'aa',
  a: 'aa',
  ɐ: 'aa',

  // Schwa and reduced vowels -> 'aa' (relaxed, slightly open)
  ə: 'aa',
  ɜ: 'aa',
  ɚ: 'aa',
  ɝ: 'aa',

  // Rounded back vowels -> 'oh' (rounded lips)
  ɔ: 'oh',
  o: 'oh',
  ɒ: 'oh',

  // Front vowels -> 'ee' (spread lips)
  i: 'ee',
  e: 'ee',
  ɛ: 'ee',
  ɪ: 'ih',

  // Back rounded vowels -> 'ou' (rounded, protruded)
  u: 'ou',
  ʊ: 'ou',
  ɵ: 'ou',
  ʉ: 'ou',

  // Mid vowels
  ɘ: 'ih',
  ɤ: 'ih',
  ø: 'oh',
  œ: 'oh',
  y: 'ou',
  ʏ: 'ou',

  // Diphthongs (use the most prominent vowel)
  aɪ: 'aa',
  aʊ: 'aa',
  eɪ: 'ee',
  oʊ: 'oh',
  ɔɪ: 'oh',
  ɪə: 'ih',
  eə: 'ee',
  ʊə: 'ou',
  aɪə: 'aa',
  aʊə: 'aa',

  // Bilabial consonants -> 'closed' / minimal (lips together)
  p: 'ih',
  b: 'ih',
  m: 'ih',

  // Labiodental consonants -> slight open (teeth on lip)
  f: 'ih',
  v: 'ih',

  // Dental consonants
  θ: 'ih',
  ð: 'ih',

  // Alveolar consonants
  t: 'ih',
  d: 'ih',
  n: 'ih',
  s: 'ih',
  z: 'ih',
  l: 'ih',
  ɾ: 'ih',

  // Postalveolar consonants
  ʃ: 'ou',
  ʒ: 'ou',
  tʃ: 'ou',
  dʒ: 'ou',

  // Retroflex
  ɹ: 'ih',
  ɻ: 'ih',

  // Velar consonants
  k: 'ih',
  g: 'ih',
  ŋ: 'ih',

  // Glottal
  h: 'aa',
  ʔ: 'ih',

  // Approximants
  w: 'ou',
  j: 'ee',
  ɥ: 'ou',

  // Japanese/Korean-specific (for multi-language support)
  ɯ: 'ou',
  ɰ: 'ih',

  // Chinese-specific tones (ignored, just map the vowels)
  ü: 'ou',

  // Default fallback
  O: 'oh', // Misaki outputs uppercase O sometimes
};

// Helper to parse hex color string to THREE.Color
function parseHexColor(hex: string): THREE.Color {
  // Remove # prefix if present, handle 0x prefix
  const cleanHex = hex.replace(/^#/, '').replace(/^0x/i, '');
  return new THREE.Color(parseInt(cleanHex, 16));
}

const NON_PICKUP_OBJECT_PREFIXES = [
  'office-floor',
  'office-back-wall',
  'office-side-wall',
  'office-window',
  'office-window-frame',
  'office-rear-window',
  'office-rear-window-frame',
  'office-rug',
  'office-desk',
  'office-monitor',
  'office-monitor-stand',
  'office-bookshelf',
  'office-door',
];
const NON_INTERACTIVE_OBJECT_PREFIXES = [
  'office-floor',
  'office-back-wall',
  'office-side-wall',
  'office-rug',
];

const JUMP_TAKEOFF_SPEED = 3.1;
const JUMP_GRAVITY = 8.6;
const INTERACTION_DISTANCE = 1.2;
const INTERACTION_PULSE_DURATION_MS = 420;

function getSpawnedRootIdFromObject(object: THREE.Object3D | null): string | null {
  let node: THREE.Object3D | null = object;
  while (node) {
    if (typeof node.userData?.spawnedRootId === 'string') {
      return node.userData.spawnedRootId;
    }
    node = node.parent;
  }
  return null;
}

function getObjectMaterials(root: THREE.Object3D): THREE.Material[] {
  const materials: THREE.Material[] = [];
  root.traverse(node => {
    if (!(node as THREE.Mesh).isMesh) return;
    const mesh = node as THREE.Mesh;
    if (!mesh.material) return;
    if (Array.isArray(mesh.material)) {
      materials.push(...mesh.material);
    } else {
      materials.push(mesh.material);
    }
  });
  return materials;
}

function getGameplayFlags(
  id: string,
  objConfig: any
): { pickable: boolean; interactable: boolean } {
  const nonPickable = NON_PICKUP_OBJECT_PREFIXES.some(prefix => id.startsWith(prefix));
  const nonInteractive = NON_INTERACTIVE_OBJECT_PREFIXES.some(prefix => id.startsWith(prefix));
  const pickableOverride =
    typeof objConfig?.pickable === 'boolean' ? objConfig.pickable : undefined;
  const interactableOverride =
    typeof objConfig?.interactable === 'boolean' ? objConfig.interactable : undefined;

  const pickable = pickableOverride ?? (!nonPickable && objConfig?.type !== 'plane');
  const interactable = interactableOverride ?? !nonInteractive;
  return { pickable, interactable };
}

export const VRMAvatar = memo(function VRMAvatar({
  modelPath,
  emotion = 'neutral',
  animation = 'idle',
  animationLoop = false,
  isSpeaking = false,
  audioLevel = 0,
  sceneState,
  lookTarget,
  moveTarget,
  mimicFrameRef,
  phonemeSchedule,
  audioStartTime,
  onRequestMoveTo,
  onMoveComplete,
  onLoad,
  onError,
  onProgress,
  onAnimationComplete,
}: VRMAvatarProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const vrmRef = useRef<VRM | null>(null);
  const clockRef = useRef(new THREE.Clock());
  const animationFrameRef = useRef<number>(0);
  const isLoadingRef = useRef(false);
  const currentModelPathRef = useRef<string | null>(null);
  const loadErrorRef = useRef<string | null>(null); // Track failed paths to prevent retry loops
  const hasAppliedIdlePoseRef = useRef(false);
  const [isSceneReady, setIsSceneReady] = useState(false);
  const [isVRMLoaded, setIsVRMLoaded] = useState(false);
  const isUserCameraControlRef = useRef(false);
  const loggedCameraRotationRef = useRef(false);
  const lastCameraAnglesRef = useRef<{ azimuth: number; polar: number }>({
    azimuth: 0,
    polar: 0,
  });

  // Scene modification refs
  const ambientLightRef = useRef<THREE.AmbientLight | null>(null);
  const directionalLightRef = useRef<THREE.DirectionalLight | null>(null);
  const spawnedObjectsRef = useRef<Map<string, THREE.Object3D>>(new Map());
  const backgroundTextureRef = useRef<THREE.Texture | null>(null);
  const textureLoaderRef = useRef<THREE.TextureLoader | null>(null);
  const gltfLoaderRef = useRef<GLTFLoader | null>(null);
  const stlLoaderRef = useRef<STLLoader | null>(null);
  const lookAtTargetRef = useRef<THREE.Object3D | null>(null);
  const lookAtOffsetTargetRef = useRef<{ x: number; y: number; z: number }>({
    x: 0,
    y: 0,
    z: 0,
  });
  const lookAtOffsetCurrentRef = useRef<{ x: number; y: number; z: number }>({
    x: 0,
    y: 0,
    z: 0,
  });
  const nextLookAtOffsetChangeAtRef = useRef(0);
  const lookAtTmpCamPosRef = useRef(new THREE.Vector3());
  const lookAtTmpCamDirRef = useRef(new THREE.Vector3());
  const lookAtTmpRightRef = useRef(new THREE.Vector3());
  const lookAtTmpUpRef = useRef(new THREE.Vector3());
  const lookAtWorldUpRef = useRef(new THREE.Vector3(0, 1, 0));

  // Locomotion helpers (avoid per-frame allocations)
  const moveTmpTargetRef = useRef(new THREE.Vector3());
  const moveTmpMatrixRef = useRef(new THREE.Matrix4());
  const moveDesiredQuatRef = useRef(new THREE.Quaternion());
  const moveBaseQuatRef = useRef(
    new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), AVATAR_BASE_ROTATION_Y)
  );
  const moveFollowTargetRef = useRef(new THREE.Vector3());
  const moveCameraOffsetRef = useRef(new THREE.Vector3());
  const moveDesiredCameraPosRef = useRef(new THREE.Vector3());
  const moveSpeedRef = useRef(0); // smoothed scalar speed for ease-in/out

  // Mixamo animation refs
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const currentActionRef = useRef<THREE.AnimationAction | null>(null);
  const fadingActionRef = useRef<THREE.AnimationAction | null>(null);
  const fbxLoaderRef = useRef<FBXLoader | null>(null);
  const loadedAnimationsRef = useRef<Map<string, THREE.AnimationClip>>(new Map());
  const jumpClipRef = useRef<THREE.AnimationClip | null>(null);
  const jumpClipLoadPromiseRef = useRef<Promise<THREE.AnimationClip | null> | null>(null);
  const jumpActionRef = useRef<THREE.AnimationAction | null>(null);
  const triggerJumpAnimationRef = useRef<(() => void) | null>(null);

  // Deferred object creation queue
  const objectCreationQueueRef = useRef<{ id: string; config: any }[]>([]);
  const objectCreationFrameRef = useRef<number>(0);

  // Store animation-related values in refs to avoid re-creating callbacks
  const animationValuesRef = useRef<AnimationRefs>({
    isSpeaking: isSpeaking,
    audioLevel: audioLevel,
    currentAnimation: animation,
    phonemeSchedule: phonemeSchedule ?? null,
    audioStartTime: audioStartTime ?? null,
  });

  const moveTargetRef = useRef<{ x: number; y: number; z: number } | null>(moveTarget ?? null);
  const onRequestMoveToRef = useRef<typeof onRequestMoveTo>(onRequestMoveTo);
  const onMoveCompleteRef = useRef<typeof onMoveComplete>(onMoveComplete);

  // Smoothed audio level for avatar movement (prevents jerky bouncing)
  const smoothedAudioLevelRef = useRef(0);
  const speakingEnergyRef = useRef(0);
  const jawBaseRotationXRef = useRef<number | null>(null);
  const jawRotationXRef = useRef(0);
  const visemeWeightsRef = useRef<Record<CanonicalViseme, number>>({
    aa: 0,
    ih: 0,
    ou: 0,
    ee: 0,
    oh: 0,
  });
  const motionPhaseRef = useRef({
    gaze: Math.random() * Math.PI * 2,
    breath: Math.random() * Math.PI * 2,
    idle: Math.random() * Math.PI * 2,
    shoulder: Math.random() * Math.PI * 2,
    speech: Math.random() * Math.PI * 2,
    hands: Math.random() * Math.PI * 2,
  });

  // Throttle for lip sync debug logging (avoid flooding logs)
  const lipSyncDebugTimeRef = useRef(0);
  const nextBlinkAtRef = useRef(1.8 + Math.random() * 2.4);
  const blinkDurationRef = useRef(0.12);
  const doubleBlinkPendingRef = useRef(false);
  const doubleBlinkDelayRef = useRef(0);
  const jumpRequestedRef = useRef(false);
  const jumpVelocityRef = useRef(0);
  const jumpOffsetRef = useRef(0);
  const selectedObjectIdRef = useRef<string | null>(null);
  const heldObjectIdRef = useRef<string | null>(null);
  const objectGameplayRef = useRef<Map<string, { pickable: boolean; interactable: boolean }>>(
    new Map()
  );
  const interactionEffectsRef = useRef<
    Map<
      string,
      { endsAt: number; durationMs: number; baseScale: THREE.Vector3; baseRotationY: number }
    >
  >(new Map());
  const selectedMaterialStateRef = useRef<
    WeakMap<THREE.Material, { emissiveHex: number; emissiveIntensity: number }>
  >(new WeakMap());
  const interactionTmpPosRef = useRef(new THREE.Vector3());
  const interactionTmpForwardRef = useRef(new THREE.Vector3());
  const heldObjectOffsetRef = useRef(new THREE.Vector3(0.08, -0.06, 0.1));
  const heldObjectRotationRef = useRef(new THREE.Euler(-0.2, 0.9, 0));

  // Keep refs in sync with props
  useEffect(() => {
    // Only log when speaking state actually changes
    if (isSpeaking !== animationValuesRef.current.isSpeaking) {
      console.log('[VRMAvatar] isSpeaking:', isSpeaking);
    }
    animationValuesRef.current.isSpeaking = isSpeaking;
    animationValuesRef.current.audioLevel = audioLevel;
    animationValuesRef.current.currentAnimation = animation;
    animationValuesRef.current.phonemeSchedule = phonemeSchedule ?? null;
    animationValuesRef.current.audioStartTime = audioStartTime ?? null;
  }, [isSpeaking, audioLevel, animation, phonemeSchedule, audioStartTime]);

  useEffect(() => {
    moveTargetRef.current = moveTarget ?? null;
  }, [moveTarget]);

  useEffect(() => {
    onRequestMoveToRef.current = onRequestMoveTo;
  }, [onRequestMoveTo]);

  useEffect(() => {
    onMoveCompleteRef.current = onMoveComplete;
  }, [onMoveComplete]);

  // Apply idle pose to bones (gets model out of T-pose when no FBX animation is playing)
  const applyIdlePose = useCallback((vrm: VRM) => {
    if (!vrm.humanoid) return;

    Object.entries(IDLE_POSE).forEach(([boneName, rotation]) => {
      const boneNode = vrm.humanoid.getNormalizedBoneNode(boneName as VRMHumanBoneName);
      if (boneNode) {
        if (rotation.x !== undefined) boneNode.rotation.x = rotation.x;
        if (rotation.y !== undefined) boneNode.rotation.y = rotation.y;
        if (rotation.z !== undefined) boneNode.rotation.z = rotation.z;
      }
    });
  }, []);

  const ensureJumpClip = useCallback(async (): Promise<THREE.AnimationClip | null> => {
    const vrm = vrmRef.current;
    if (!vrm) {
      return null;
    }
    if (jumpClipRef.current) {
      return jumpClipRef.current;
    }
    if (jumpClipLoadPromiseRef.current) {
      return jumpClipLoadPromiseRef.current;
    }

    const jumpUrl = getAnimationUrl('jump');
    if (!jumpUrl) {
      return null;
    }

    if (!fbxLoaderRef.current) {
      fbxLoaderRef.current = new FBXLoader();
    }

    jumpClipLoadPromiseRef.current = new Promise(resolve => {
      fbxLoaderRef.current!.load(
        jumpUrl,
        fbx => {
          const clip = loadMixamoAnimation(fbx, vrm);
          if (clip) {
            jumpClipRef.current = clip;
          }
          resolve(clip ?? null);
        },
        undefined,
        error => {
          console.error('[VRMAvatar] Failed to load jump animation FBX:', error);
          resolve(null);
        }
      );
    });

    const clip = await jumpClipLoadPromiseRef.current;
    jumpClipLoadPromiseRef.current = null;
    return clip;
  }, []);

  const triggerJumpAnimation = useCallback(() => {
    const vrm = vrmRef.current;
    if (!vrm || !isSceneReady || !isVRMLoaded) {
      return;
    }

    const play = (clip: THREE.AnimationClip | null) => {
      if (!clip || !vrmRef.current) {
        return;
      }

      if (!mixerRef.current) {
        mixerRef.current = new THREE.AnimationMixer(vrmRef.current.scene);
      }

      const mixer = mixerRef.current;
      if (!mixer) {
        return;
      }

      if (jumpActionRef.current) {
        jumpActionRef.current.stop();
        jumpActionRef.current = null;
      }

      if (currentActionRef.current) {
        fadingActionRef.current = currentActionRef.current;
        currentActionRef.current.fadeOut(0.14);
        currentActionRef.current = null;
      }

      const action = mixer.clipAction(clip);
      action.reset();
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = false;
      action.fadeIn(0.08);
      action.play();
      jumpActionRef.current = action;

      const handleFinished = (event: any) => {
        if (event.action !== action) {
          return;
        }
        mixer.removeEventListener('finished', handleFinished);
        if (jumpActionRef.current === action) {
          jumpActionRef.current = null;
        }
      };

      mixer.addEventListener('finished', handleFinished);
    };

    if (jumpClipRef.current) {
      play(jumpClipRef.current);
      return;
    }

    void ensureJumpClip().then(play);
  }, [ensureJumpClip, isSceneReady, isVRMLoaded]);

  useEffect(() => {
    triggerJumpAnimationRef.current = triggerJumpAnimation;
  }, [triggerJumpAnimation]);

  const applyObjectGameplayMetadata = useCallback(
    (obj: THREE.Object3D, id: string, objConfig: any) => {
      const flags = getGameplayFlags(id, objConfig);
      objectGameplayRef.current.set(id, flags);
      obj.traverse(node => {
        node.userData.spawnedRootId = id;
        node.userData.avatarGameplay = flags;
      });
    },
    []
  );

  const setObjectHighlight = useCallback((id: string | null, highlighted: boolean) => {
    if (!id) return;
    const object = spawnedObjectsRef.current.get(id);
    if (!object) return;

    const materials = getObjectMaterials(object);
    materials.forEach(material => {
      const matAny = material as any;
      if (!matAny.emissive || typeof matAny.emissive.getHex !== 'function') {
        return;
      }

      if (highlighted) {
        if (!selectedMaterialStateRef.current.has(material)) {
          selectedMaterialStateRef.current.set(material, {
            emissiveHex: matAny.emissive.getHex(),
            emissiveIntensity:
              typeof matAny.emissiveIntensity === 'number' ? matAny.emissiveIntensity : 1,
          });
        }
        matAny.emissive.setHex(0x2f8fff);
        if (typeof matAny.emissiveIntensity === 'number') {
          matAny.emissiveIntensity = Math.max(0.8, matAny.emissiveIntensity);
        }
      } else {
        const saved = selectedMaterialStateRef.current.get(material);
        if (saved) {
          matAny.emissive.setHex(saved.emissiveHex);
          if (typeof matAny.emissiveIntensity === 'number') {
            matAny.emissiveIntensity = saved.emissiveIntensity;
          }
          selectedMaterialStateRef.current.delete(material);
        }
      }
    });
  }, []);

  const setSelectedObjectId = useCallback(
    (id: string | null) => {
      const prevId = selectedObjectIdRef.current;
      if (prevId === id) return;
      setObjectHighlight(prevId, false);
      selectedObjectIdRef.current = id;
      setObjectHighlight(id, true);
    },
    [setObjectHighlight]
  );

  const findNearestInteractableObjectId = useCallback((maxDistance = INTERACTION_DISTANCE) => {
    const vrm = vrmRef.current;
    if (!vrm?.scene) return null;

    const avatarPos = vrm.scene.position;
    let nearestId: string | null = null;
    let nearestDistance = maxDistance;

    spawnedObjectsRef.current.forEach((obj, id) => {
      if (id === heldObjectIdRef.current) return;
      const flags = objectGameplayRef.current.get(id);
      if (flags && !flags.interactable) return;

      obj.getWorldPosition(interactionTmpPosRef.current);
      const distance = interactionTmpPosRef.current.distanceTo(avatarPos);
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestId = id;
      }
    });

    return nearestId;
  }, []);

  const dropHeldObject = useCallback(
    (forwardDistance = 0.45) => {
      const heldId = heldObjectIdRef.current;
      if (!heldId) return false;

      const vrm = vrmRef.current;
      const scene = sceneRef.current;
      const heldObject = spawnedObjectsRef.current.get(heldId);
      heldObjectIdRef.current = null;
      if (!vrm?.scene || !scene || !heldObject) {
        return false;
      }

      scene.attach(heldObject);
      interactionTmpForwardRef.current
        .set(0, 0, -1)
        .applyQuaternion(vrm.scene.quaternion)
        .normalize();
      heldObject.position.copy(vrm.scene.position);
      heldObject.position.addScaledVector(interactionTmpForwardRef.current, forwardDistance);

      const bounds = new THREE.Box3().setFromObject(heldObject);
      const size = new THREE.Vector3();
      bounds.getSize(size);
      heldObject.position.y = Math.max(0.03, size.y * 0.5);
      heldObject.rotation.y += Math.PI * 0.12;
      setSelectedObjectId(heldId);
      return true;
    },
    [setSelectedObjectId]
  );

  const pickUpObject = useCallback(
    (id: string) => {
      const vrm = vrmRef.current;
      const object = spawnedObjectsRef.current.get(id);
      if (!vrm?.humanoid || !object) return false;

      const flags = objectGameplayRef.current.get(id);
      if (flags && !flags.pickable) return false;

      if (heldObjectIdRef.current && heldObjectIdRef.current !== id) {
        dropHeldObject();
      }

      const handBone =
        vrm.humanoid.getNormalizedBoneNode('rightHand' as VRMHumanBoneName) ??
        vrm.humanoid.getNormalizedBoneNode('leftHand' as VRMHumanBoneName);
      if (!handBone) return false;

      handBone.attach(object);
      object.position.copy(heldObjectOffsetRef.current);
      object.rotation.copy(heldObjectRotationRef.current);
      heldObjectIdRef.current = id;
      setSelectedObjectId(id);
      return true;
    },
    [dropHeldObject, setSelectedObjectId]
  );

  const triggerObjectInteraction = useCallback(
    (id: string) => {
      const obj = spawnedObjectsRef.current.get(id);
      if (!obj) return false;

      const flags = objectGameplayRef.current.get(id);
      if (flags && !flags.interactable) return false;

      // Small scene-specific interaction: toggle monitor screen between idle and active.
      if (id === 'office-monitor-screen') {
        const materials = getObjectMaterials(obj);
        materials.forEach(material => {
          const matAny = material as any;
          if (matAny.color && typeof matAny.color.getHexString === 'function') {
            const current = `#${matAny.color.getHexString()}`;
            matAny.color = parseHexColor(
              current.toLowerCase() === '#1a1a2e' ? '#6BD3FF' : '#1a1a2e'
            );
            matAny.needsUpdate = true;
          }
        });
      }

      interactionEffectsRef.current.set(id, {
        endsAt: performance.now() + INTERACTION_PULSE_DURATION_MS,
        durationMs: INTERACTION_PULSE_DURATION_MS,
        baseScale: obj.scale.clone(),
        baseRotationY: obj.rotation.y,
      });
      setSelectedObjectId(id);
      return true;
    },
    [setSelectedObjectId]
  );

  const handleGameplayKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;

      if (event.code === 'Space') {
        if (!event.repeat) {
          jumpRequestedRef.current = true;
        }
        event.preventDefault();
        return;
      }

      if (event.code === 'KeyE') {
        if (event.repeat) return;
        event.preventDefault();

        if (heldObjectIdRef.current) {
          dropHeldObject();
          return;
        }

        const targetId = selectedObjectIdRef.current ?? findNearestInteractableObjectId();
        if (targetId) {
          pickUpObject(targetId);
        }
        return;
      }

      if (event.code === 'KeyF') {
        if (event.repeat) return;
        event.preventDefault();
        const targetId = selectedObjectIdRef.current ?? findNearestInteractableObjectId();
        if (targetId) {
          triggerObjectInteraction(targetId);
        }
      }
    },
    [dropHeldObject, findNearestInteractableObjectId, pickUpObject, triggerObjectInteraction]
  );

  const selectObjectAtPoint = useCallback(
    (clientX: number, clientY: number) => {
      const renderer = rendererRef.current;
      const camera = cameraRef.current;
      if (!renderer || !camera) return null;

      const rect = renderer.domElement.getBoundingClientRect();
      const x = ((clientX - rect.left) / rect.width) * 2 - 1;
      const y = -(((clientY - rect.top) / rect.height) * 2 - 1);
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(new THREE.Vector2(x, y), camera);

      const rootObjects = Array.from(spawnedObjectsRef.current.values());
      const hits = raycaster.intersectObjects(rootObjects, true);
      for (const hit of hits) {
        const rootId = getSpawnedRootIdFromObject(hit.object);
        if (!rootId) continue;
        const flags = objectGameplayRef.current.get(rootId);
        if (flags && !flags.interactable) continue;
        setSelectedObjectId(rootId);
        return rootId;
      }

      setSelectedObjectId(null);
      return null;
    },
    [setSelectedObjectId]
  );

  // Initialize Three.js scene
  const initScene = useCallback(() => {
    if (!containerRef.current) return;

    const container = containerRef.current;
    const width = container.clientWidth;
    const height = container.clientHeight;

    // Renderer - optimized for performance
    // Use powerPreference: 'low-power' to prefer integrated GPU on laptops
    // Limit pixel ratio to 1.5 to reduce GPU load on Retina displays
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'low-power',
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(parseHexColor('#F5F0ED'), 1);
    renderer.domElement.tabIndex = 0;
    renderer.domElement.style.outline = 'none';
    renderer.domElement.setAttribute(
      'aria-label',
      'Avatar scene controls: double-click to move, Space to jump, click to select objects, E to pick up/drop, F to interact'
    );
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    // Scene
    const scene = new THREE.Scene();
    // Match default scene background (office-anime) so we don't flash a black/slate background on open.
    scene.background = parseHexColor('#F5F0ED');
    sceneRef.current = scene;

    // LookAt target helper object (we move this around for camera eye-contact offsets and look_at actions)
    const lookAtTarget = new THREE.Object3D();
    lookAtTarget.name = 'vrm-lookat-target';
    lookAtTarget.position.set(0, 1.2, 1.5);
    lookAtTargetRef.current = lookAtTarget;
    scene.add(lookAtTarget);

    // Camera - positioned to show avatar face with desk/computer visible to the left
    // Desk is angled at avatar's left, camera from front-right captures both
    const camera = new THREE.PerspectiveCamera(35, width / height, 0.1, 1000);
    const baseTarget = new THREE.Vector3(0, 1.0, AVATAR_BASE_POSITION_Z);
    camera.position.copy(baseTarget.clone().add(getCameraOffset(CAMERA_BASE_DISTANCE)));
    cameraRef.current = camera;

    // Controls
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(baseTarget); // Look at avatar's face/upper body
    controls.enablePan = false;
    controls.enableZoom = true;
    controls.enableRotate = true;
    controls.minDistance = 0.3;
    controls.maxDistance = 3;
    controls.update();
    controlsRef.current = controls;

    const handleCameraControlStart = () => {
      isUserCameraControlRef.current = true;
      loggedCameraRotationRef.current = false;
      lastCameraAnglesRef.current = {
        azimuth: controls.getAzimuthalAngle(),
        polar: controls.getPolarAngle(),
      };
    };

    const handleCameraControlEnd = () => {
      isUserCameraControlRef.current = false;
      loggedCameraRotationRef.current = false;
    };

    const handleCameraControlChange = () => {
      if (!isUserCameraControlRef.current || loggedCameraRotationRef.current) {
        return;
      }

      const current = {
        azimuth: controls.getAzimuthalAngle(),
        polar: controls.getPolarAngle(),
      };
      const delta =
        Math.abs(current.azimuth - lastCameraAnglesRef.current.azimuth) +
        Math.abs(current.polar - lastCameraAnglesRef.current.polar);

      if (delta > 0.01) {
        console.log(
          `[VRMAvatar] User rotated camera azimuth=${current.azimuth.toFixed(4)} polar=${current.polar.toFixed(4)}`
        );
        loggedCameraRotationRef.current = true;
      }

      lastCameraAnglesRef.current = current;
    };

    controls.addEventListener('start', handleCameraControlStart);
    controls.addEventListener('end', handleCameraControlEnd);
    controls.addEventListener('change', handleCameraControlChange);

    // Lighting - brighter for better avatar visibility
    const directionalLight = new THREE.DirectionalLight(0xffffff, 1.2);
    directionalLight.position.set(1.4, 2.2, -1.6);
    scene.add(directionalLight);
    directionalLightRef.current = directionalLight;

    // Add fill light from the other side
    const fillLight = new THREE.DirectionalLight(0xffffff, 0.5);
    fillLight.position.set(-1.2, 1.3, -0.8);
    scene.add(fillLight);

    const ambientLight = new THREE.AmbientLight(0xffffff, 0.85);
    scene.add(ambientLight);
    ambientLightRef.current = ambientLight;

    // Initialize texture loader
    textureLoaderRef.current = new THREE.TextureLoader();

    // Initialize GLTF loader for model spawning
    const loader = new GLTFLoader();
    loader.register(parser => new VRMLoaderPlugin(parser));
    gltfLoaderRef.current = loader;
    stlLoaderRef.current = new STLLoader();

    const handleDblClick = (ev: MouseEvent) => {
      const cb = onRequestMoveToRef.current;
      if (!cb) return;

      const rect = renderer.domElement.getBoundingClientRect();
      const x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      const y = -(((ev.clientY - rect.top) / rect.height) * 2 - 1);

      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(new THREE.Vector2(x, y), camera);

      // Intersect an infinite ground plane at y=0.
      const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
      const point = new THREE.Vector3();
      if (raycaster.ray.intersectPlane(plane, point)) {
        cb({ x: point.x, y: 0, z: point.z });
      }
    };
    const handlePointerDown = () => {
      renderer.domElement.focus({ preventScroll: true });
    };
    const handleClick = (ev: MouseEvent) => {
      selectObjectAtPoint(ev.clientX, ev.clientY);
    };
    const handleKeyDown = (ev: KeyboardEvent) => {
      handleGameplayKeyDown(ev);
    };
    renderer.domElement.addEventListener('pointerdown', handlePointerDown);
    renderer.domElement.addEventListener('click', handleClick);
    renderer.domElement.addEventListener('keydown', handleKeyDown);
    renderer.domElement.addEventListener('dblclick', handleDblClick);
    if ((window as any).__AGLIT_AVATAR_TEST_MODE__) {
      window.requestAnimationFrame(() => {
        renderer.domElement.focus({ preventScroll: true });
      });
    }

    // Expose a capture helper for tool-driven screenshots (executed from the main process).
    // This avoids needing preserveDrawingBuffer and lets us capture from an "avatar POV" camera.
    (window as any).__AGLIT_CAPTURE_AVATAR_VIEW__ = async (
      opts?: {
        mode?: 'avatar_pov' | 'current_camera';
        width?: number;
        height?: number;
      } | null
    ) => {
      const mode = opts?.mode ?? 'avatar_pov';
      const widthPx = Math.max(64, Math.min(2048, Math.floor(opts?.width ?? 800)));
      const heightPx = Math.max(64, Math.min(2048, Math.floor(opts?.height ?? 450)));

      const renderer = rendererRef.current;
      const scene = sceneRef.current;
      const mainCamera = cameraRef.current;
      if (!renderer || !scene || !mainCamera) {
        return { ok: false, error: 'scene_not_ready' };
      }

      // Pick capture camera.
      let captureCamera: THREE.Camera = mainCamera;
      let tempCamera: THREE.PerspectiveCamera | null = null;
      if (mode === 'avatar_pov' && vrmRef.current?.humanoid) {
        const head = vrmRef.current.humanoid.getNormalizedBoneNode('head' as VRMHumanBoneName);
        if (head) {
          const headPos = new THREE.Vector3();
          const headQuat = new THREE.Quaternion();
          head.getWorldPosition(headPos);
          head.getWorldQuaternion(headQuat);

          const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(headQuat).normalize();
          const up = new THREE.Vector3(0, 1, 0);
          const camPos = headPos.clone().addScaledVector(forward, 0.06).addScaledVector(up, 0.03);
          const lookAt = headPos.clone().addScaledVector(forward, 1.2);

          tempCamera = new THREE.PerspectiveCamera(60, widthPx / heightPx, 0.01, 1000);
          tempCamera.position.copy(camPos);
          tempCamera.up.copy(up);
          tempCamera.lookAt(lookAt);
          tempCamera.updateMatrixWorld(true);
          captureCamera = tempCamera;
        }
      }

      const renderTarget = new THREE.WebGLRenderTarget(widthPx, heightPx, {
        depthBuffer: true,
        stencilBuffer: false,
      });

      const prevTarget = renderer.getRenderTarget();
      renderer.setRenderTarget(renderTarget);
      renderer.render(scene, captureCamera);

      const pixels = new Uint8Array(widthPx * heightPx * 4);
      renderer.readRenderTargetPixels(renderTarget, 0, 0, widthPx, heightPx, pixels);
      renderer.setRenderTarget(prevTarget);
      renderTarget.dispose();
      tempCamera = null;

      // Convert RGBA bytes into a PNG data URL (flip Y).
      const canvas = document.createElement('canvas');
      canvas.width = widthPx;
      canvas.height = heightPx;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return { ok: false, error: 'no_2d_context' };
      }

      const img = ctx.createImageData(widthPx, heightPx);
      const rowBytes = widthPx * 4;
      for (let y = 0; y < heightPx; y++) {
        const srcStart = (heightPx - 1 - y) * rowBytes;
        const dstStart = y * rowBytes;
        img.data.set(pixels.subarray(srcStart, srcStart + rowBytes), dstStart);
      }
      ctx.putImageData(img, 0, 0);
      const dataUrl = canvas.toDataURL('image/png');
      return { ok: true, mode, width: widthPx, height: heightPx, dataUrl };
    };

    setIsSceneReady(true);

    return () => {
      setIsSceneReady(false);
      // Dispose spawned objects
      spawnedObjectsRef.current.forEach(obj => {
        scene.remove(obj);
        if ((obj as THREE.Mesh).geometry) {
          (obj as THREE.Mesh).geometry.dispose();
        }
        if ((obj as THREE.Mesh).material) {
          const mat = (obj as THREE.Mesh).material;
          const materials = Array.isArray(mat) ? mat.flat() : [mat];
          materials.forEach((m: THREE.Material) => m.dispose());
        }
      });
      spawnedObjectsRef.current.clear();

      // Dispose background texture
      if (backgroundTextureRef.current) {
        backgroundTextureRef.current.dispose();
        backgroundTextureRef.current = null;
      }

      renderer.dispose();
      container.removeChild(renderer.domElement);
      controls.removeEventListener('start', handleCameraControlStart);
      controls.removeEventListener('end', handleCameraControlEnd);
      controls.removeEventListener('change', handleCameraControlChange);
      renderer.domElement.removeEventListener('pointerdown', handlePointerDown);
      renderer.domElement.removeEventListener('click', handleClick);
      renderer.domElement.removeEventListener('keydown', handleKeyDown);
      renderer.domElement.removeEventListener('dblclick', handleDblClick);
      setSelectedObjectId(null);
      heldObjectIdRef.current = null;
      interactionEffectsRef.current.clear();
      objectGameplayRef.current.clear();

      if ((window as any).__AGLIT_CAPTURE_AVATAR_VIEW__) {
        delete (window as any).__AGLIT_CAPTURE_AVATAR_VIEW__;
      }
      if ((window as any).__AGLIT_AVATAR_GAMEPLAY_STATE__) {
        delete (window as any).__AGLIT_AVATAR_GAMEPLAY_STATE__;
      }
    };
  }, [handleGameplayKeyDown, selectObjectAtPoint, setSelectedObjectId]);

  // Helper to hide bunny ears and accessories
  const hideBunnyEars = useCallback((model: THREE.Object3D) => {
    model.traverse((obj: THREE.Object3D) => {
      // Hide objects named "icosphere" (bunny ears geometry)
      if (obj.name && obj.name.toLowerCase().includes('icosphere')) {
        obj.visible = false;
      }

      // Hide meshes with rabbit/accessory materials
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh;
        if (mesh.material) {
          const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          materials.forEach((mat: THREE.Material) => {
            const name = (mat.name || '').toLowerCase();
            if (name.includes('rabbit') || name.includes('accessory') || name.includes('bunny')) {
              mesh.visible = false;
            }
          });
        }
      }
    });
  }, []);

  // Add glasses to the VRM avatar
  const addGlasses = useCallback((vrm: VRM) => {
    // Remove existing glasses
    const existing = vrm.scene.getObjectByName('glasses-group');
    if (existing) existing.parent?.remove(existing);

    // Get head bone world position for placement
    const headBone = vrm.humanoid?.getNormalizedBoneNode('head' as VRMHumanBoneName);
    if (!headBone) {
      console.warn('[VRMAvatar] No head bone found for glasses');
      return;
    }

    const headPos = new THREE.Vector3();
    headBone.getWorldPosition(headPos);
    console.log(
      '[VRMAvatar] Head world position:',
      headPos.x.toFixed(3),
      headPos.y.toFixed(3),
      headPos.z.toFixed(3)
    );

    const material = new THREE.MeshBasicMaterial({
      color: 0xdcdce1,
      side: THREE.DoubleSide,
    });

    const lensRadius = 0.028;
    const tubeRadius = 0.005;
    const lensSpacing = 0.025;

    const glassesGroup = new THREE.Group();
    glassesGroup.name = 'glasses-group';

    const leftLens = new THREE.Mesh(
      new THREE.TorusGeometry(lensRadius, tubeRadius, 8, 24),
      material
    );
    leftLens.position.set(lensSpacing, 0, 0);
    leftLens.frustumCulled = false;
    glassesGroup.add(leftLens);

    const rightLens = new THREE.Mesh(
      new THREE.TorusGeometry(lensRadius, tubeRadius, 8, 24),
      material
    );
    rightLens.position.set(-lensSpacing, 0, 0);
    rightLens.frustumCulled = false;
    glassesGroup.add(rightLens);

    const bridgeWidth = (lensSpacing - lensRadius) * 2 + 0.006;
    const bridge = new THREE.Mesh(
      new THREE.BoxGeometry(bridgeWidth, tubeRadius * 2, tubeRadius * 2),
      material
    );
    bridge.frustumCulled = false;
    glassesGroup.add(bridge);

    const templeLen = 0.065;
    const templeX = lensSpacing + lensRadius;
    const leftTemple = new THREE.Mesh(
      new THREE.BoxGeometry(tubeRadius * 2, tubeRadius * 2, templeLen),
      material
    );
    leftTemple.position.set(templeX, 0, -templeLen / 2);
    leftTemple.frustumCulled = false;
    glassesGroup.add(leftTemple);

    const rightTemple = new THREE.Mesh(
      new THREE.BoxGeometry(tubeRadius * 2, tubeRadius * 2, templeLen),
      material
    );
    rightTemple.position.set(-templeX, 0, -templeLen / 2);
    rightTemple.frustumCulled = false;
    glassesGroup.add(rightTemple);

    // Attach to raw head bone so glasses follow head rotation
    const rawHead = vrm.humanoid?.getRawBoneNode('head' as VRMHumanBoneName);
    if (rawHead) {
      // Position in head-bone local space: Y=eye height, Z=face forward
      glassesGroup.position.set(0, 0.046, 0.028);
      glassesGroup.frustumCulled = false;
      rawHead.add(glassesGroup);
      console.log(
        '[VRMAvatar] Glasses attached to raw head bone:',
        rawHead.name,
        'children now:',
        rawHead.children.length
      );
    } else {
      // Fallback: add to scene at world position
      glassesGroup.position.set(headPos.x, headPos.y + 0.046, headPos.z + 0.028);
      glassesGroup.frustumCulled = false;
      vrm.scene.add(glassesGroup);
      console.log('[VRMAvatar] Glasses added to scene at world pos (fallback)');
    }
  }, []);

  // Handle successful VRM load (shared between desktop and mobile paths)
  const handleVRMLoaded = useCallback(
    (gltf: any) => {
      // Get VRM from userData (set by VRMLoaderPlugin)
      const vrm = gltf.userData.vrm as VRM | undefined;
      if (!vrm) {
        console.error('[VRMAvatar] VRM not found in gltf userData');
        isLoadingRef.current = false;
        currentModelPathRef.current = null;
        onError?.(new Error('VRM not found in gltf'));
        return;
      }

      // Defer heavy operations to avoid blocking UI
      // Use setTimeout to yield to the main thread between operations
      setTimeout(() => {
        // Remove old model if exists
        if (vrmRef.current) {
          sceneRef.current?.remove(vrmRef.current.scene);
        }

        // Reset mixer when VRM changes - the old mixer's root is the old VRM scene
        // which will cause binding errors if we try to play animations on it
        if (mixerRef.current) {
          mixerRef.current.stopAllAction();
          mixerRef.current = null;
        }
        currentActionRef.current = null;
        loadedAnimationsRef.current.clear();

        vrm.scene.rotation.y = AVATAR_BASE_ROTATION_Y;
        vrm.scene.position.z = AVATAR_BASE_POSITION_Z;

        // Add to scene
        sceneRef.current?.add(vrm.scene);

        // Store VRM reference
        vrmRef.current = vrm;

        // Debug: Log available expressions for lip sync
        if (vrm.expressionManager) {
          // Get expression names - expressions is an array of VRMExpression objects
          const expressionNames: string[] = [];
          const exprs = vrm.expressionManager.expressions;
          if (Array.isArray(exprs)) {
            exprs.forEach(expr => {
              if (expr.expressionName) expressionNames.push(expr.expressionName);
            });
          }
          console.log('[VRMAvatar] VRM loaded with expressions:', expressionNames.join(', '));
          // Check all viseme variants
          const hasV1 = VISEMES_V1.filter(v => expressionNames.includes(v));
          const hasV0Preset = VISEMES_V0_PRESET.filter(v => expressionNames.includes(v));
          const hasV0Name = VISEMES_V0_NAME.filter(v => expressionNames.includes(v));
          console.log(
            '[VRMAvatar] V1 visemes (aa,ih,ou):',
            hasV1.length > 0 ? hasV1.join(', ') : 'NONE'
          );
          console.log(
            '[VRMAvatar] V0 preset (a,i,u):',
            hasV0Preset.length > 0 ? hasV0Preset.join(', ') : 'NONE'
          );
          console.log(
            '[VRMAvatar] V0 name (A,I,U):',
            hasV0Name.length > 0 ? hasV0Name.join(', ') : 'NONE'
          );
          if (hasV1.length === 0 && hasV0Preset.length === 0 && hasV0Name.length === 0) {
            console.error('[VRMAvatar] ❌ NO VISEME EXPRESSIONS! Lip sync will NOT work.');
          }
        } else {
          console.error('[VRMAvatar] ❌ No expressionManager! Lip sync will NOT work.');
        }

        setTimeout(() => {
          // Hide bunny ears and accessories (deferred)
          hideBunnyEars(vrm.scene);

          // Add glasses to the avatar
          addGlasses(vrm);

          setTimeout(() => {
            // Apply idle pose to get out of T-pose (FBX animations will override when playing)
            applyIdlePose(vrm);
            hasAppliedIdlePoseRef.current = true;

            // Adjust camera using bone positions
            if (cameraRef.current && controlsRef.current && containerRef.current) {
              // Get head and spine positions from VRM humanoid bones
              const headBone = vrm.humanoid?.getNormalizedBoneNode('head' as VRMHumanBoneName);
              const spineBone = vrm.humanoid?.getNormalizedBoneNode('spine' as VRMHumanBoneName);
              const hipsBone = vrm.humanoid?.getNormalizedBoneNode('hips' as VRMHumanBoneName);

              // Get world positions
              const headPos = new THREE.Vector3();
              const spinePos = new THREE.Vector3();
              const hipsPos = new THREE.Vector3();

              headBone?.getWorldPosition(headPos);
              spineBone?.getWorldPosition(spinePos);
              hipsBone?.getWorldPosition(hipsPos);

              // Estimate top of head (head bone + offset for hair/top of head)
              const headTopY = headPos.y + 0.18; // Add ~18cm for top of head/hair
              const waistY = hipsPos.y; // Hips are roughly at waist level

              const upperHalfHeight = headTopY - waistY;

              // Padding above head (12%)
              const topPadding = upperHalfHeight * 0.12;

              // Get container aspect ratio
              const containerWidth = containerRef.current.clientWidth;
              const containerHeight = containerRef.current.clientHeight;
              const aspect = containerWidth / containerHeight;

              // FOV is 35 degrees vertical
              const vFov = 35;
              const halfFovRad = ((vFov / 2) * Math.PI) / 180;

              // Calculate distance so view spans from waist to top+padding
              const viewHeight = upperHalfHeight + topPadding;
              const cameraDistance = viewHeight / 2 / Math.tan(halfFovRad);

              // Target at center of view range
              const targetY = waistY + viewHeight / 2;
              const centerX = 0;
              const centerZ = AVATAR_BASE_POSITION_Z;

              const target = new THREE.Vector3(centerX, targetY, centerZ);
              cameraRef.current.position.copy(target.clone().add(getCameraOffset(cameraDistance)));
              controlsRef.current.target.copy(target);
              cameraRef.current.aspect = aspect;
              cameraRef.current.updateProjectionMatrix();
              controlsRef.current.update();
            }

            isLoadingRef.current = false;
            setIsVRMLoaded(true);

            // Animation loading is handled by the animation effect when isVRMLoaded changes.
            // Don't pre-load greeting here - let the animation effect handle it to avoid
            // race conditions and ensure proper conversion for this VRM instance.
            onLoad?.();
          }, 0);
        }, 0);
      }, 0);
    },
    [onLoad, onError, hideBunnyEars, addGlasses, applyIdlePose]
  );

  // Load VRM model (uses cache if available)
  const loadModel = useCallback(() => {
    if (!sceneRef.current) return;

    // Guard against redundant loads and retry loops on errors
    if (isLoadingRef.current) {
      return;
    }
    // If model is already loaded, still notify parent (they may have remounted)
    if (currentModelPathRef.current === modelPath && vrmRef.current) {
      onLoad?.();
      return;
    }
    // Don't retry if we already failed loading this exact path
    if (loadErrorRef.current === modelPath) {
      return;
    }

    isLoadingRef.current = true;
    currentModelPathRef.current = modelPath;

    // Check cache first - instant load if available
    const cached = getCachedVRM(modelPath);
    if (cached) {
      onProgress?.(100);
      // Clone the VRM scene so we don't share state between instances
      // But reuse the same VRM instance for now (cloning VRM is complex)
      handleVRMLoaded(cached.gltf);
      return;
    }

    // Apply mobile blob URL patches (once, globally)
    applyMobilePatchesOnce();

    try {
      const loader = gltfLoaderRef.current ?? new GLTFLoader();
      if (!gltfLoaderRef.current) {
        loader.register(parser => new VRMLoaderPlugin(parser));
        gltfLoaderRef.current = loader;
      }

      loader.load(
        modelPath,
        gltf => {
          // Cache the loaded model for future use
          const vrm = gltf.userData.vrm as VRM | undefined;
          if (vrm) {
            vrm.scene.rotation.y = AVATAR_BASE_ROTATION_Y;
            vrmCache.set(modelPath, { vrm, gltf, loadedAt: Date.now() });
          }
          handleVRMLoaded(gltf);
        },
        (progress: ProgressEvent) => {
          if (progress.total > 0) {
            const percent = Math.round((progress.loaded / progress.total) * 100);
            onProgress?.(percent);
          }
        },
        (error: unknown) => {
          isLoadingRef.current = false;
          loadErrorRef.current = modelPath;
          onError?.(error as Error);
        }
      );
    } catch (error) {
      isLoadingRef.current = false;
      loadErrorRef.current = modelPath;
      onError?.(error as Error);
    }
  }, [modelPath, onLoad, onError, onProgress, handleVRMLoaded]);

  // Add glasses whenever VRM finishes loading (backup for cache-hit path)
  useEffect(() => {
    if (isVRMLoaded && vrmRef.current) {
      addGlasses(vrmRef.current);
    }
  }, [isVRMLoaded, addGlasses]);

  // Animation loop - uses refs for frequently changing values
  const animate = useCallback(() => {
    // Always schedule next frame first to keep loop running
    animationFrameRef.current = requestAnimationFrame(animate);

    // Skip rendering if scene not ready yet
    if (!rendererRef.current || !sceneRef.current || !cameraRef.current) {
      return;
    }

    const delta = clockRef.current.getDelta();

    // Update VRM LookAt.
    // Default: eye contact with camera, with small offsets (micro-saccades) so it feels less robotic.
    // If lookTarget is provided, override to that world-space point.
    if (vrmRef.current?.lookAt && cameraRef.current && lookAtTargetRef.current) {
      const time = clockRef.current.getElapsedTime();

      if (
        lookTarget &&
        Number.isFinite(lookTarget.x) &&
        Number.isFinite(lookTarget.y) &&
        Number.isFinite(lookTarget.z)
      ) {
        lookAtOffsetCurrentRef.current.x *= 0.9;
        lookAtOffsetCurrentRef.current.y *= 0.9;
        lookAtTargetRef.current.position.set(lookTarget.x, lookTarget.y, lookTarget.z);
      } else {
        // Occasionally change the camera offset target.
        if (time >= nextLookAtOffsetChangeAtRef.current) {
          const speaking = animationValuesRef.current.isSpeaking;
          const span = speaking ? 0.012 : 0.024;
          lookAtOffsetTargetRef.current = {
            x: (Math.random() - 0.5) * span,
            y: (Math.random() - 0.5) * span,
            z: 0,
          };
          nextLookAtOffsetChangeAtRef.current =
            time + (speaking ? 1.7 : 1.0) + Math.random() * (speaking ? 1.5 : 2.2);
        }

        const camPos = lookAtTmpCamPosRef.current;
        const camDir = lookAtTmpCamDirRef.current;
        const right = lookAtTmpRightRef.current;
        const trueUp = lookAtTmpUpRef.current;
        const worldUp = lookAtWorldUpRef.current;

        cameraRef.current.getWorldPosition(camPos);
        cameraRef.current.getWorldDirection(camDir);

        right.crossVectors(camDir, worldUp).normalize();
        trueUp.crossVectors(right, camDir).normalize();

        const o = lookAtOffsetCurrentRef.current;
        const t = lookAtOffsetTargetRef.current;
        o.x += (t.x - o.x) * 0.08;
        o.y += (t.y - o.y) * 0.08;
        const gazeDriftX = Math.sin(time * 0.53 + motionPhaseRef.current.gaze) * 0.0018;
        const gazeDriftY = Math.sin(time * 0.81 + motionPhaseRef.current.gaze * 0.7) * 0.0014;
        lookAtTargetRef.current.position
          .copy(camPos)
          .addScaledVector(right, o.x + gazeDriftX)
          .addScaledVector(trueUp, o.y + gazeDriftY);
      }

      vrmRef.current.lookAt.target = lookAtTargetRef.current;
    }

    // Update VRM (handles spring bones, physics, lookAt, etc.)
    if (vrmRef.current?.update) {
      vrmRef.current.update(delta);
    }

    // Update Mixamo animation mixer
    if (mixerRef.current) {
      mixerRef.current.update(delta);
    }

    // Procedural animation - breathing, swaying, and subtle bone movements
    if (vrmRef.current?.scene) {
      const vrm = vrmRef.current;
      const time = clockRef.current.getElapsedTime();
      const { audioLevel: level, isSpeaking: speaking } = animationValuesRef.current;
      const phases = motionPhaseRef.current;

      // Scene-level breathing motion - subtle vertical movement
      const breathingOffset =
        Math.sin(time * 1.22 + phases.breath) * 0.0024 +
        Math.sin(time * 2.4 + phases.breath * 0.7) * 0.0011;

      // Smooth the audio level to prevent jerky bouncing
      // Use exponential smoothing: new = old + alpha * (target - old)
      const targetAudioLevel = speaking ? Math.min(1, level) : 0;
      const smoothingFactor = 0.15; // Lower = smoother but slower response
      smoothedAudioLevelRef.current +=
        smoothingFactor * (targetAudioLevel - smoothedAudioLevelRef.current);

      const speakingEnergyTarget = speaking
        ? Math.min(1, Math.pow(Math.max(0, smoothedAudioLevelRef.current) * 1.7, 0.82))
        : 0;
      const speakingEnergyResponse = speakingEnergyTarget > speakingEnergyRef.current ? 0.2 : 0.1;
      speakingEnergyRef.current +=
        (speakingEnergyTarget - speakingEnergyRef.current) * speakingEnergyResponse;

      // Keep scene position stable, add a small "talk bob" while speaking.
      const speakIntensity = speakingEnergyRef.current;
      const normalizedLevel = Math.min(1, Math.max(0, level));
      // Decouple mouth articulation from analyser spikes so TTS still looks clearly "spoken".
      const mouthDrive = speaking
        ? Math.min(1, Math.max(0.48, speakIntensity * 1.75, 0.22 + normalizedLevel * 0.78))
        : 0;
      const talkBobWave =
        Math.sin(time * 5.8 + phases.speech) * 0.7 +
        Math.sin(time * 9.4 + phases.speech * 0.6) * 0.3;
      const talkBob = talkBobWave * 0.0017 * speakIntensity;

      if (jumpRequestedRef.current && jumpOffsetRef.current <= 0.0001) {
        jumpVelocityRef.current = JUMP_TAKEOFF_SPEED;
        jumpOffsetRef.current = 0.001;
        triggerJumpAnimationRef.current?.();
      }
      jumpRequestedRef.current = false;

      if (jumpOffsetRef.current > 0 || jumpVelocityRef.current > 0) {
        jumpVelocityRef.current -= JUMP_GRAVITY * Math.max(0, delta);
        jumpOffsetRef.current += jumpVelocityRef.current * Math.max(0, delta);
        if (jumpOffsetRef.current <= 0) {
          jumpOffsetRef.current = 0;
          jumpVelocityRef.current = 0;
        }
      }

      vrm.scene.position.y = breathingOffset + talkBob + jumpOffsetRef.current;

      // Click-to-move locomotion (XZ plane). Y is controlled by breathing/talk bob above.
      const target = moveTargetRef.current;
      if (target) {
        const dx = target.x - vrm.scene.position.x;
        const dz = target.z - vrm.scene.position.z;
        const dist = Math.hypot(dx, dz);
        const maxSpeed = 0.75; // units/sec
        if (dist < 0.03) {
          moveSpeedRef.current = 0;
          moveTargetRef.current = null;
          try {
            onMoveCompleteRef.current?.();
          } catch {
            // ignore
          }
        } else if (dist > 0) {
          // Smooth acceleration/deceleration for less "teleporty" starts/stops.
          const targetSpeed = dist < 0.25 ? maxSpeed * (dist / 0.25) : maxSpeed;
          const alpha = 0.12;
          moveSpeedRef.current += alpha * (targetSpeed - moveSpeedRef.current);
          const step = Math.min(dist, moveSpeedRef.current * Math.max(0, delta));
          vrm.scene.position.x += (dx / dist) * step;
          vrm.scene.position.z += (dz / dist) * step;

          // Turn the body to face movement direction (smoothly).
          const lookTarget = moveTmpTargetRef.current.set(target.x, vrm.scene.position.y, target.z);
          const m = moveTmpMatrixRef.current;
          m.lookAt(vrm.scene.position, lookTarget, lookAtWorldUpRef.current);
          moveDesiredQuatRef.current.setFromRotationMatrix(m);
          vrm.scene.quaternion.slerp(moveDesiredQuatRef.current, 0.12);

          // Gently keep orbit target near the avatar while moving unless the user is actively dragging.
          const controls = controlsRef.current;
          const camera = cameraRef.current;
          if (controls && camera && !isUserCameraControlRef.current) {
            moveFollowTargetRef.current.set(vrm.scene.position.x, 1.0, vrm.scene.position.z);
            // Preserve the user's current orbit offset by translating the camera with the target.
            // This avoids the "swinging around" feeling when only the target moves.
            moveCameraOffsetRef.current.copy(camera.position).sub(controls.target);

            controls.target.lerp(moveFollowTargetRef.current, 0.12);
            moveDesiredCameraPosRef.current.copy(controls.target).add(moveCameraOffsetRef.current);
            camera.position.lerp(moveDesiredCameraPosRef.current, 0.12);
            controls.update();
          }
        }
      } else {
        // Return to the default "desk-facing" pose when not moving.
        moveSpeedRef.current = 0;
        vrm.scene.quaternion.slerp(moveBaseQuatRef.current, 0.04);
      }

      const now = performance.now();
      interactionEffectsRef.current.forEach((effect, id) => {
        const obj = spawnedObjectsRef.current.get(id);
        if (!obj || heldObjectIdRef.current === id) {
          interactionEffectsRef.current.delete(id);
          return;
        }

        const remaining = effect.endsAt - now;
        if (remaining <= 0) {
          obj.scale.copy(effect.baseScale);
          obj.rotation.y = effect.baseRotationY;
          interactionEffectsRef.current.delete(id);
          return;
        }

        const progress = 1 - remaining / effect.durationMs;
        const pulse = 1 + Math.sin(progress * Math.PI * 4) * (1 - progress) * 0.12;
        obj.scale.copy(effect.baseScale).multiplyScalar(pulse);
        obj.rotation.y =
          effect.baseRotationY + Math.sin(progress * Math.PI * 2) * 0.25 * (1 - progress);
      });

      // Apply procedural idle pose when no FBX animation is playing
      // Check both current and fading actions to prevent fighting during transitions
      const currentAction = currentActionRef.current;
      const fadingAction = fadingActionRef.current;
      const currentIsActive = currentAction && currentAction.getEffectiveWeight() > 0.01;
      const fadingWeight = fadingAction ? fadingAction.getEffectiveWeight() : 0;
      const fadingIsActive = fadingWeight > 0.01;

      // Clear fading action ref once it's fully faded
      if (fadingAction && !fadingIsActive) {
        fadingActionRef.current = null;
      }

      // Smoothly blend to procedural idle pose
      // Use inverse of fading weight as blend factor (0 = full FBX, 1 = full procedural)
      const blendFactor = fadingIsActive ? 1 - fadingWeight : 1;

      if (!currentIsActive && vrm.humanoid && blendFactor > 0) {
        Object.entries(IDLE_POSE).forEach(([boneName, rotation]) => {
          const boneNode = vrm.humanoid?.getNormalizedBoneNode(boneName as VRMHumanBoneName);
          if (boneNode) {
            // Interpolate towards target rotation
            if (rotation.x !== undefined) {
              boneNode.rotation.x += (rotation.x - boneNode.rotation.x) * blendFactor * 0.15;
            }
            if (rotation.y !== undefined) {
              boneNode.rotation.y += (rotation.y - boneNode.rotation.y) * blendFactor * 0.15;
            }
            if (rotation.z !== undefined) {
              boneNode.rotation.z += (rotation.z - boneNode.rotation.z) * blendFactor * 0.15;
            }
          }
        });

        // Layer natural, low-frequency body motion on top of the static idle pose.
        if (!mimicFrameRef?.current?.pose) {
          const hips = vrm.humanoid.getNormalizedBoneNode('hips');
          const chest = vrm.humanoid.getNormalizedBoneNode('chest');
          const spine = vrm.humanoid.getNormalizedBoneNode('spine');
          const neck = vrm.humanoid.getNormalizedBoneNode('neck');
          const head = vrm.humanoid.getNormalizedBoneNode('head');
          const leftShoulder = vrm.humanoid.getNormalizedBoneNode('leftShoulder');
          const rightShoulder = vrm.humanoid.getNormalizedBoneNode('rightShoulder');
          const leftUpperArm = vrm.humanoid.getNormalizedBoneNode('leftUpperArm');
          const rightUpperArm = vrm.humanoid.getNormalizedBoneNode('rightUpperArm');

          const idleSway =
            (Math.sin(time * 0.55 + phases.idle) * 0.022 +
              Math.sin(time * 1.05 + phases.idle * 0.6) * 0.01) *
            blendFactor;
          const idleBreath = Math.sin(time * 1.2 + phases.breath) * 0.017 * blendFactor;
          const shoulderRoll = Math.sin(time * 0.92 + phases.shoulder) * 0.013 * blendFactor;
          const weightShift = Math.sin(time * 0.43 + phases.idle * 1.4) * 0.018 * blendFactor;

          if (hips) {
            hips.rotation.y += (idleSway * 0.45 - hips.rotation.y) * 0.03;
            hips.rotation.z += (weightShift * 0.35 - hips.rotation.z) * 0.028;
          }

          if (spine) {
            spine.rotation.y += (idleSway - spine.rotation.y) * 0.038;
            spine.rotation.x += (0.01 + idleBreath * 0.38 - spine.rotation.x) * 0.032;
          }
          if (chest) {
            chest.rotation.x += (-0.018 + idleBreath * 0.95 - chest.rotation.x) * 0.05;
            chest.rotation.y += (weightShift * 0.2 - chest.rotation.y) * 0.038;
            chest.rotation.z += (shoulderRoll - chest.rotation.z) * 0.042;
          }
          if (neck) {
            neck.rotation.y += (idleSway * 0.22 - neck.rotation.y) * 0.04;
          }
          if (head) {
            head.rotation.x += (-0.01 + idleBreath * 0.15 - head.rotation.x) * 0.03;
            head.rotation.z += (-weightShift * 0.12 - head.rotation.z) * 0.035;
          }
          if (leftShoulder) {
            leftShoulder.rotation.z +=
              (0.06 - shoulderRoll * 0.72 - leftShoulder.rotation.z) * 0.04;
          }
          if (rightShoulder) {
            rightShoulder.rotation.z +=
              (-0.06 - shoulderRoll * 0.72 - rightShoulder.rotation.z) * 0.04;
          }
          if (leftUpperArm) {
            leftUpperArm.rotation.z +=
              (0.08 + shoulderRoll * 0.58 - leftUpperArm.rotation.z) * 0.038;
          }
          if (rightUpperArm) {
            rightUpperArm.rotation.z +=
              (-0.08 + shoulderRoll * 0.58 - rightUpperArm.rotation.z) * 0.038;
          }
        }
      }

      // Speaking gestures: light head/neck motion for more lifelike voice mode.
      // Only apply when procedural idle is active (no FBX) and mimic isn't driving pose.
      if (
        speaking &&
        speakIntensity > 0.05 &&
        !currentIsActive &&
        !mimicFrameRef?.current?.pose &&
        vrm.humanoid
      ) {
        const neck = vrm.humanoid.getNormalizedBoneNode('neck');
        const head = vrm.humanoid.getNormalizedBoneNode('head');
        const chest = vrm.humanoid.getNormalizedBoneNode('chest');
        const leftUpperArm = vrm.humanoid.getNormalizedBoneNode('leftUpperArm');
        const rightUpperArm = vrm.humanoid.getNormalizedBoneNode('rightUpperArm');
        const nod =
          (Math.sin(time * 2.3 + phases.speech * 1.3) * 0.022 +
            Math.sin(time * 4.5 + phases.speech * 0.2) * 0.01) *
          speakIntensity;
        const sway =
          (Math.sin(time * 1.6 + phases.speech * 0.8) * 0.024 +
            Math.sin(time * 3.2 + phases.speech) * 0.009) *
          speakIntensity;
        const handBeatLeft = Math.sin(time * 3.1 + phases.hands) * 0.028 * speakIntensity;
        const handBeatRight = Math.sin(time * 2.8 + phases.hands + 1.1) * 0.024 * speakIntensity;
        const torsoLean = -0.02 + Math.sin(time * 1.8 + phases.speech) * 0.012 * speakIntensity;
        if (neck) {
          neck.rotation.x += (nod - neck.rotation.x) * 0.075;
          neck.rotation.y += (sway - neck.rotation.y) * 0.07;
        }
        if (head) {
          head.rotation.z += (-sway * 0.45 - head.rotation.z) * 0.055;
          head.rotation.x += (nod * 0.35 - head.rotation.x) * 0.05;
        }
        if (chest) {
          chest.rotation.x += (torsoLean - chest.rotation.x) * 0.055;
          chest.rotation.y += (sway * 0.32 - chest.rotation.y) * 0.045;
        }
        if (leftUpperArm) {
          leftUpperArm.rotation.z +=
            (0.085 - handBeatLeft * 0.85 - leftUpperArm.rotation.z) * 0.045;
          leftUpperArm.rotation.x += (-0.27 + nod * 0.35 - leftUpperArm.rotation.x) * 0.04;
        }
        if (rightUpperArm) {
          rightUpperArm.rotation.z += (-0.085 + handBeatRight - rightUpperArm.rotation.z) * 0.045;
          rightUpperArm.rotation.x += (-0.255 + nod * 0.42 - rightUpperArm.rotation.x) * 0.04;
        }
      }

      if (vrm.humanoid && !mimicFrameRef?.current?.face) {
        const jaw = vrm.humanoid.getNormalizedBoneNode('jaw');
        if (jaw) {
          if (jawBaseRotationXRef.current === null) {
            jawBaseRotationXRef.current = jaw.rotation.x;
            jawRotationXRef.current = jaw.rotation.x;
          }
          const baseJawX = jawBaseRotationXRef.current ?? 0;
          const jawPulse = speaking
            ? Math.sin(time * 10.5 + phases.speech * 0.35) * 0.032 * mouthDrive
            : 0;
          const jawTarget = speaking ? baseJawX + mouthDrive * 0.15 + jawPulse : baseJawX;
          const jawLerp = speaking ? 0.38 : 0.22;
          jawRotationXRef.current += (jawTarget - jawRotationXRef.current) * jawLerp;
          jaw.rotation.x = jawRotationXRef.current;
        } else {
          jawBaseRotationXRef.current = null;
        }
      }

      // Apply lip sync when speaking using expressions (v3 API uses expressionManager)
      if (vrm.expressionManager) {
        const { phonemeSchedule: schedule, audioStartTime: startTime } = animationValuesRef.current;
        const visemeTargets: Record<CanonicalViseme, number> = {
          aa: 0,
          ih: 0,
          ou: 0,
          ee: 0,
          oh: 0,
        };
        const expressionNames = new Set<string>();
        const exprs = vrm.expressionManager.expressions;
        if (Array.isArray(exprs)) {
          for (const expr of exprs) {
            if (typeof expr.expressionName === 'string') {
              expressionNames.add(expr.expressionName);
            }
          }
        }

        if (speaking) {
          // Keep subtle mouth motion even when TTS level samples are sparse.
          const effectiveLevel = Math.max(level, 0.2);
          const mouthAmplitude = Math.min(1, Math.max(0.52, mouthDrive));
          visemeTargets.aa = Math.max(visemeTargets.aa, 0.05 + mouthAmplitude * 0.08);
          if (schedule && schedule.length > 0 && startTime) {
            const audioElapsed = (Date.now() - startTime) / 1000;
            const currentPhoneme = schedule.find(
              p => audioElapsed >= p.start && audioElapsed < p.end
            );
            if (currentPhoneme) {
              const mappedViseme = IPA_TO_VISEME[currentPhoneme.phoneme] || 'aa';
              const viseme = CANONICAL_VISEMES.includes(mappedViseme as CanonicalViseme)
                ? (mappedViseme as CanonicalViseme)
                : 'aa';

              const phonemeDuration = Math.max(0.04, currentPhoneme.end - currentPhoneme.start);
              const progress = Math.min(
                1,
                Math.max(0, (audioElapsed - currentPhoneme.start) / phonemeDuration)
              );
              const eased = Math.sin(progress * Math.PI);
              const baseIntensity =
                Math.min(0.92, 0.2 + Math.pow(Math.max(0, effectiveLevel), 0.73) * 0.78) *
                mouthAmplitude;
              const intensity = Math.min(0.95, baseIntensity * (0.4 + eased * 0.6));
              visemeTargets[viseme] = intensity;
              if (viseme !== 'aa') {
                visemeTargets.aa = Math.max(visemeTargets.aa, intensity * 0.18);
              }

              if (time - lipSyncDebugTimeRef.current > 1) {
                lipSyncDebugTimeRef.current = time;
                console.log('[VRMAvatar] Phoneme LipSync:', {
                  phoneme: currentPhoneme.phoneme,
                  viseme,
                  elapsed: audioElapsed.toFixed(2),
                  progress: progress.toFixed(2),
                  intensity: intensity.toFixed(2),
                });
              }
            }
          } else {
            const visemeIndex = Math.floor((time * 5.5) % CANONICAL_VISEMES.length);
            const viseme = CANONICAL_VISEMES[visemeIndex];
            const intensity = (0.14 + Math.max(0, effectiveLevel) * 0.58) * mouthAmplitude;
            visemeTargets[viseme] = Math.min(0.72, intensity);
            visemeTargets.aa = Math.max(visemeTargets.aa, intensity * 0.22);
          }
        }

        ALL_VISEME_EXPRESSION_NAMES.forEach(exprName => {
          if (!expressionNames.has(exprName)) return;
          try {
            vrm.expressionManager!.setValue(exprName, 0);
          } catch {
            // ignore expressions unsupported by this model version
          }
        });

        CANONICAL_VISEMES.forEach(viseme => {
          const currentValue = visemeWeightsRef.current[viseme];
          const targetValue = visemeTargets[viseme];
          const lerpFactor = targetValue > currentValue ? 0.38 : 0.22;
          const nextValue = currentValue + (targetValue - currentValue) * lerpFactor;
          visemeWeightsRef.current[viseme] = nextValue < 0.002 ? 0 : nextValue;

          const resolvedExpression = CANONICAL_VISEME_CANDIDATES[viseme].find(name =>
            expressionNames.has(name)
          );
          if (!resolvedExpression) return;
          try {
            vrm.expressionManager!.setValue(resolvedExpression, visemeWeightsRef.current[viseme]);
          } catch {
            // ignore expressions unsupported by this model version
          }
        });
      }

      // Natural blinking (only when not mimicking)
      if (vrm.expressionManager && !mimicFrameRef?.current?.face) {
        let blinkIntensity = 0;
        const blinkStart = nextBlinkAtRef.current;
        const blinkDuration = blinkDurationRef.current;
        const blinkProgress = (time - blinkStart) / Math.max(0.05, blinkDuration);
        if (blinkProgress >= 0 && blinkProgress <= 1) {
          blinkIntensity = Math.sin(blinkProgress * Math.PI);
        } else if (blinkProgress > 1) {
          if (doubleBlinkPendingRef.current) {
            doubleBlinkPendingRef.current = false;
            nextBlinkAtRef.current = time + doubleBlinkDelayRef.current;
            blinkDurationRef.current = 0.09 + Math.random() * 0.03;
          } else {
            const triggerDoubleBlink = Math.random() < 0.18;
            if (triggerDoubleBlink) {
              doubleBlinkPendingRef.current = true;
              doubleBlinkDelayRef.current = 0.1 + Math.random() * 0.15;
            }
            const baseDelay = speaking ? 2.0 : 2.6;
            const variance = speaking ? 1.8 : 3.4;
            nextBlinkAtRef.current = time + baseDelay + Math.random() * variance;
            blinkDurationRef.current = 0.1 + Math.random() * 0.05;
          }
        }
        vrm.expressionManager.setValue('blink', blinkIntensity);
      }

      // Apply mimic frame data (high-frequency motion capture)
      const mimicFrame = mimicFrameRef?.current;
      if (mimicFrame) {
        // Apply face blendshapes
        if (mimicFrame.face && vrm.expressionManager) {
          // Map common ARKit blendshapes to VRM expressions
          const faceShapeMap: Record<string, string> = {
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

          Object.entries(mimicFrame.face).forEach(([shapeName, value]) => {
            const vrmExpression = faceShapeMap[shapeName] || shapeName.toLowerCase();
            try {
              vrm.expressionManager?.setValue(vrmExpression, value);
            } catch {
              // Expression may not exist, ignore
            }
          });
        }

        // Apply body pose rotations
        if (mimicFrame.pose && vrm.humanoid) {
          Object.entries(mimicFrame.pose).forEach(([boneName, quaternion]) => {
            const vrmBoneName = boneName as VRMHumanBoneName;
            const bone = vrm.humanoid?.getNormalizedBoneNode(vrmBoneName);
            if (bone && quaternion) {
              const [x, y, z, w] = quaternion;
              bone.quaternion.set(x, y, z, w);
            }
          });
        }

        // Apply left hand rotations
        if (mimicFrame.leftHand && vrm.humanoid) {
          Object.entries(mimicFrame.leftHand).forEach(([boneName, quaternion]) => {
            // Convert finger bone names to VRM format (e.g., "thumbProximal" -> "leftThumbProximal")
            const vrmBoneName =
              `left${boneName.charAt(0).toUpperCase()}${boneName.slice(1)}` as VRMHumanBoneName;
            const bone = vrm.humanoid?.getNormalizedBoneNode(vrmBoneName);
            if (bone && quaternion) {
              const [x, y, z, w] = quaternion;
              bone.quaternion.set(x, y, z, w);
            }
          });
        }

        // Apply right hand rotations
        if (mimicFrame.rightHand && vrm.humanoid) {
          Object.entries(mimicFrame.rightHand).forEach(([boneName, quaternion]) => {
            const vrmBoneName =
              `right${boneName.charAt(0).toUpperCase()}${boneName.slice(1)}` as VRMHumanBoneName;
            const bone = vrm.humanoid?.getNormalizedBoneNode(vrmBoneName);
            if (bone && quaternion) {
              const [x, y, z, w] = quaternion;
              bone.quaternion.set(x, y, z, w);
            }
          });
        }
      }
    }

    if ((window as any).__AGLIT_AVATAR_TEST_MODE__) {
      const avatarPos = vrmRef.current?.scene?.position;
      const spawnedObjects = Array.from(spawnedObjectsRef.current.entries()).map(([id, obj]) => ({
        id,
        x: obj.position.x,
        y: obj.position.y,
        z: obj.position.z,
      }));
      (window as any).__AGLIT_AVATAR_GAMEPLAY_STATE__ = {
        avatar: avatarPos
          ? { x: avatarPos.x, y: avatarPos.y, z: avatarPos.z }
          : { x: 0, y: 0, z: 0 },
        jumpOffset: jumpOffsetRef.current,
        moveTarget: moveTargetRef.current,
        selectedObjectId: selectedObjectIdRef.current,
        heldObjectId: heldObjectIdRef.current,
        spawnedObjects,
      };
    }

    controlsRef.current?.update();
    rendererRef.current.render(sceneRef.current, cameraRef.current);
  }, [mimicFrameRef]); // Depend on mimicFrameRef (stable ref)

  // Apply emotion using expressions (v3 API)
  useEffect(() => {
    if (!vrmRef.current?.expressionManager) return;

    const expressionManager = vrmRef.current.expressionManager;
    const emotionShapes = EMOTION_BLEND_SHAPES[emotion];

    // Reset emotion-related expressions
    const allEmotionExpressions = ['happy', 'sad', 'angry', 'relaxed', 'aa', 'oh'];
    allEmotionExpressions.forEach(exprName => {
      expressionManager.setValue(exprName, 0);
    });

    // Apply new emotion expressions
    Object.entries(emotionShapes).forEach(([exprName, value]) => {
      expressionManager.setValue(exprName, value);
    });
  }, [emotion]);

  // Play Mixamo animation when animation prop changes or VRM loads
  useEffect(() => {
    const vrm = vrmRef.current;
    if (!vrm || !isSceneReady || !isVRMLoaded) return;

    const animUrl = getAnimationUrl(animation);
    if (!animUrl) {
      // No FBX file for this animation (e.g., 'idle'), use procedural animation
      if (currentActionRef.current) {
        // Track the fading action so we don't apply procedural pose until it's done
        fadingActionRef.current = currentActionRef.current;
        currentActionRef.current.fadeOut(0.8);
        currentActionRef.current = null;
      }
      return;
    }

    // Check if animation is already cached (component-level first, then global)
    let cachedClip = loadedAnimationsRef.current.get(animation);
    if (!cachedClip) {
      // Check global animation cache
      const globalCached = getCachedAnimation(animation);
      if (globalCached) {
        loadedAnimationsRef.current.set(animation, globalCached);
        cachedClip = globalCached;
      }
    }
    if (cachedClip) {
      playAnimationClip(vrm, cachedClip);
      return;
    }

    // Load FBX animation
    if (!fbxLoaderRef.current) {
      fbxLoaderRef.current = new FBXLoader();
    }

    fbxLoaderRef.current.load(
      animUrl,
      fbx => {
        const clip = loadMixamoAnimation(fbx, vrm);
        if (clip) {
          loadedAnimationsRef.current.set(animation, clip);
          // Also add to global cache for next time
          setCachedAnimation(animation, clip);
          playAnimationClip(vrm, clip);
        }
      },
      undefined,
      error => {
        console.error('[VRMAvatar] Failed to load animation FBX:', animation, error);
      }
    );

    function playAnimationClip(vrm: VRM, clip: THREE.AnimationClip) {
      if (!mixerRef.current) {
        mixerRef.current = new THREE.AnimationMixer(vrm.scene);
      }

      if (currentActionRef.current) {
        const fadeOutSeconds = animation === 'walking' || animation === 'running' ? 0.25 : 0.8;
        currentActionRef.current.fadeOut(fadeOutSeconds);
      }

      const action = mixerRef.current.clipAction(clip);
      action.reset();

      // Some animations should play once (not loop)
      const oneTimeAnimations = [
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
      ];
      // Hold animations play once and hold at the final pose (don't return to idle)
      // Used for poses that should persist while a condition is true (e.g., thinking while waiting)
      const holdAnimations = ['thinking', 'listening'];
      const isOneTime = oneTimeAnimations.includes(animation);
      const isHold = holdAnimations.includes(animation);
      const shouldLoopOneShot = Boolean(animationLoop) && isOneTime && !isHold;
      if (isHold) {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      } else if (isOneTime && !shouldLoopOneShot) {
        action.setLoop(THREE.LoopOnce, 1);
        // Clamp to last frame so avatar holds the pose long enough for a smooth fade.
        action.clampWhenFinished = true;
      } else if (shouldLoopOneShot) {
        action.setLoop(THREE.LoopRepeat, Infinity);
        action.clampWhenFinished = false;
      }

      const fadeInSeconds = animation === 'walking' || animation === 'running' ? 0.25 : 0.8;
      action.fadeIn(fadeInSeconds);
      action.play();
      currentActionRef.current = action;

      // Listen for animation finish on one-time animations (NOT hold animations)
      // Hold animations stay in their final pose until explicitly changed
      if (isOneTime && !isHold && !shouldLoopOneShot && mixerRef.current) {
        const mixer = mixerRef.current;
        const finishedAnimation = animation; // Capture current animation name
        const onFinished = (event: THREE.Event & { action: THREE.AnimationAction }) => {
          if (event.action === action) {
            mixer.removeEventListener('finished', onFinished as any);
            // Fade out the finished animation smoothly instead of abruptly stopping
            // This allows procedural idle to blend in gradually
            fadingActionRef.current = action;
            action.fadeOut(1.2); // Slow fade for smooth transition to idle
            currentActionRef.current = null;
            onAnimationComplete?.(finishedAnimation);
          }
        };
        mixer.addEventListener('finished', onFinished as any);
      }
    }
  }, [animation, animationLoop, isSceneReady, isVRMLoaded, onAnimationComplete]);

  // Apply background changes
  useEffect(() => {
    if (!isSceneReady || !sceneRef.current || !sceneState?.background) return;

    const scene = sceneRef.current;
    const renderer = rendererRef.current;
    const { type, color, imageUrl } = sceneState.background;

    if (type === 'color' && color) {
      // Dispose old texture if switching from image to color
      if (backgroundTextureRef.current) {
        backgroundTextureRef.current.dispose();
        backgroundTextureRef.current = null;
      }
      scene.background = parseHexColor(color);
      if (renderer) {
        renderer.setClearColor(parseHexColor(color), 1);
      }
    } else if (type === 'image' && imageUrl && textureLoaderRef.current) {
      textureLoaderRef.current.load(
        imageUrl,
        texture => {
          // Dispose old texture
          if (backgroundTextureRef.current) {
            backgroundTextureRef.current.dispose();
          }
          backgroundTextureRef.current = texture;
          scene.background = texture;
          if (renderer) {
            renderer.setClearColor(0x000000, 1);
          }
        },
        undefined,
        undefined
      );
    }
  }, [isSceneReady, sceneState?.background]);

  // Apply lighting changes
  useEffect(() => {
    if (!isSceneReady || !sceneState?.lighting) return;

    const { ambient, directional } = sceneState.lighting;

    if (ambient && ambientLightRef.current) {
      if (ambient.color) {
        ambientLightRef.current.color = parseHexColor(ambient.color);
      }
      if (ambient.intensity !== undefined) {
        ambientLightRef.current.intensity = ambient.intensity;
      }
    }

    if (directional && directionalLightRef.current) {
      if (directional.color) {
        directionalLightRef.current.color = parseHexColor(directional.color);
      }
      if (directional.intensity !== undefined) {
        directionalLightRef.current.intensity = directional.intensity;
      }
      if (directional.position) {
        directionalLightRef.current.position.set(
          directional.position.x,
          directional.position.y,
          directional.position.z
        );
      }
    }
  }, [isSceneReady, sceneState?.lighting]);

  // Helper to create a single spawned object
  const createSpawnedObject = useCallback(
    (
      id: string,
      objConfig: any,
      scene: THREE.Scene,
      currentObjects: Map<string, THREE.Object3D>
    ) => {
      let geometry: THREE.BufferGeometry | null = null;
      let mesh: THREE.Mesh | null = null;

      switch (objConfig.type) {
        case 'box':
          geometry = new THREE.BoxGeometry(1, 1, 1);
          break;
        case 'sphere':
          // Reduce sphere segments for performance (16 instead of 32)
          geometry = new THREE.SphereGeometry(0.5, 16, 16);
          break;
        case 'cylinder':
          // Reduce cylinder segments for performance (16 instead of 32)
          geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 16);
          break;
        case 'plane':
          geometry = new THREE.PlaneGeometry(1, 1);
          break;
        case 'model':
          if (!objConfig.modelUrl) return;
          {
            const url = String(objConfig.modelUrl);
            const pathPart = url.split('#')[0]!.split('?')[0]!.toLowerCase();
            const isStl = pathPart.endsWith('.stl');

            if (isStl && stlLoaderRef.current) {
              stlLoaderRef.current.load(
                url,
                stlGeometry => {
                  try {
                    stlGeometry.computeVertexNormals();
                  } catch {
                    // Ignore; some STL files may already have normals.
                  }

                  const material = new THREE.MeshStandardMaterial({
                    color: objConfig.color ? parseHexColor(objConfig.color) : 0x888888,
                  });
                  const stlMesh = new THREE.Mesh(stlGeometry, material);
                  stlMesh.name = id;

                  if (objConfig.position) {
                    stlMesh.position.set(
                      objConfig.position.x ?? 0,
                      objConfig.position.y ?? 0,
                      objConfig.position.z ?? 0
                    );
                  }
                  if (objConfig.rotation) {
                    stlMesh.rotation.set(
                      objConfig.rotation.x ?? 0,
                      objConfig.rotation.y ?? 0,
                      objConfig.rotation.z ?? 0
                    );
                  }
                  if (objConfig.scale) {
                    stlMesh.scale.set(
                      objConfig.scale.x ?? 1,
                      objConfig.scale.y ?? 1,
                      objConfig.scale.z ?? 1
                    );
                  }

                  applyObjectGameplayMetadata(stlMesh, id, objConfig);
                  scene.add(stlMesh);
                  currentObjects.set(id, stlMesh);
                },
                undefined,
                undefined
              );
              return;
            }

            // Default: GLTF/GLB
            if (gltfLoaderRef.current) {
              gltfLoaderRef.current.load(
                url,
                gltf => {
                  const model = gltf.scene;
                  model.name = id;

                  if (objConfig.position) {
                    model.position.set(
                      objConfig.position.x ?? 0,
                      objConfig.position.y ?? 0,
                      objConfig.position.z ?? 0
                    );
                  }
                  if (objConfig.rotation) {
                    model.rotation.set(
                      objConfig.rotation.x ?? 0,
                      objConfig.rotation.y ?? 0,
                      objConfig.rotation.z ?? 0
                    );
                  }
                  if (objConfig.scale) {
                    model.scale.set(
                      objConfig.scale.x ?? 1,
                      objConfig.scale.y ?? 1,
                      objConfig.scale.z ?? 1
                    );
                  }
                  applyObjectGameplayMetadata(model, id, objConfig);
                  scene.add(model);
                  currentObjects.set(id, model);
                },
                undefined,
                undefined
              );
            }
            return; // Model loading is async
          }
      }

      if (geometry) {
        const materialOptions: THREE.MeshStandardMaterialParameters = {
          color: objConfig.color ? parseHexColor(objConfig.color) : 0x888888,
        };

        if (objConfig.type === 'plane') {
          materialOptions.side = THREE.DoubleSide;
        }

        const material = new THREE.MeshStandardMaterial(materialOptions);
        mesh = new THREE.Mesh(geometry, material);
        mesh.name = id;

        if (objConfig.position) {
          mesh.position.set(
            objConfig.position.x ?? 0,
            objConfig.position.y ?? 0,
            objConfig.position.z ?? 0
          );
        }
        if (objConfig.rotation) {
          mesh.rotation.set(
            objConfig.rotation.x ?? 0,
            objConfig.rotation.y ?? 0,
            objConfig.rotation.z ?? 0
          );
        }
        if (objConfig.scale) {
          mesh.scale.set(objConfig.scale.x ?? 1, objConfig.scale.y ?? 1, objConfig.scale.z ?? 1);
        }

        applyObjectGameplayMetadata(mesh, id, objConfig);
        scene.add(mesh);
        currentObjects.set(id, mesh);
      }
    },
    [applyObjectGameplayMetadata]
  );

  // Process deferred object creation queue (2 objects per frame)
  const processObjectQueue = useCallback(() => {
    const queue = objectCreationQueueRef.current;
    const scene = sceneRef.current;
    const currentObjects = spawnedObjectsRef.current;

    if (queue.length === 0 || !scene) {
      objectCreationFrameRef.current = 0;
      return;
    }

    // Create up to 2 objects per frame
    const batch = queue.splice(0, 2);
    batch.forEach(({ id, config }) => {
      if (!currentObjects.has(id)) {
        createSpawnedObject(id, config, scene, currentObjects);
      }
    });

    // Continue processing if more objects remain
    if (queue.length > 0) {
      objectCreationFrameRef.current = requestAnimationFrame(processObjectQueue);
    } else {
      objectCreationFrameRef.current = 0;
    }
  }, [createSpawnedObject]);

  // Apply spawned objects (deferred creation to avoid blocking)
  useEffect(() => {
    if (!isSceneReady || !sceneRef.current || !sceneState) return;

    const scene = sceneRef.current;
    const currentObjects = spawnedObjectsRef.current;
    const desiredObjects = new Map(sceneState.spawnedObjects.map(obj => [obj.id, obj]));

    // Cancel any pending object creation
    if (objectCreationFrameRef.current) {
      cancelAnimationFrame(objectCreationFrameRef.current);
      objectCreationFrameRef.current = 0;
    }
    objectCreationQueueRef.current = [];

    // Remove objects that are no longer in state
    currentObjects.forEach((threeObj, id) => {
      if (!desiredObjects.has(id)) {
        if (selectedObjectIdRef.current === id) {
          setSelectedObjectId(null);
        }
        if (heldObjectIdRef.current === id) {
          heldObjectIdRef.current = null;
        }
        interactionEffectsRef.current.delete(id);
        objectGameplayRef.current.delete(id);
        scene.remove(threeObj);
        if ((threeObj as THREE.Mesh).geometry) {
          (threeObj as THREE.Mesh).geometry.dispose();
        }
        if ((threeObj as THREE.Mesh).material) {
          const mat = (threeObj as THREE.Mesh).material;
          const materials = Array.isArray(mat) ? mat.flat() : [mat];
          materials.forEach((m: THREE.Material) => m.dispose());
        }
        currentObjects.delete(id);
      }
    });

    // Queue objects for deferred creation
    desiredObjects.forEach((objConfig, id) => {
      if (currentObjects.has(id)) {
        // Object already exists, update transform
        const existingObj = currentObjects.get(id)!;
        applyObjectGameplayMetadata(existingObj, id, objConfig);
        if (objConfig.position) {
          existingObj.position.set(
            objConfig.position.x ?? 0,
            objConfig.position.y ?? 0,
            objConfig.position.z ?? 0
          );
        }
        if (objConfig.rotation) {
          existingObj.rotation.set(
            objConfig.rotation.x ?? 0,
            objConfig.rotation.y ?? 0,
            objConfig.rotation.z ?? 0
          );
        }
        if (objConfig.scale) {
          existingObj.scale.set(
            objConfig.scale.x ?? 1,
            objConfig.scale.y ?? 1,
            objConfig.scale.z ?? 1
          );
        }
        return;
      }

      // Queue for deferred creation
      objectCreationQueueRef.current.push({ id, config: objConfig });
    });

    // Start processing the queue
    if (objectCreationQueueRef.current.length > 0) {
      objectCreationFrameRef.current = requestAnimationFrame(processObjectQueue);
    }

    return () => {
      if (objectCreationFrameRef.current) {
        cancelAnimationFrame(objectCreationFrameRef.current);
      }
    };
  }, [
    applyObjectGameplayMetadata,
    isSceneReady,
    processObjectQueue,
    sceneState?.spawnedObjects,
    setSelectedObjectId,
  ]);

  // Dynamically position desk objects based on avatar's arm proportions after VRM loads
  useEffect(() => {
    if (!isVRMLoaded || !vrmRef.current) return;

    let attempts = 0;
    const maxAttempts = 10;
    let timeoutId: ReturnType<typeof setTimeout>;

    const positionDeskObjects = () => {
      attempts++;
      const vrm = vrmRef.current;
      if (!vrm) return;

      const objects = spawnedObjectsRef.current;
      if (objects.size === 0) {
        if (attempts < maxAttempts) {
          timeoutId = setTimeout(positionDeskObjects, 100);
        }
        return;
      }

      // Force matrix update to get accurate world positions
      vrm.scene.updateMatrixWorld(true);

      // Get arm bones to calculate desk position based on proportions
      const spine = vrm.humanoid?.getNormalizedBoneNode('spine' as VRMHumanBoneName);
      const leftUpperArm = vrm.humanoid?.getNormalizedBoneNode('leftUpperArm' as VRMHumanBoneName);
      const leftLowerArm = vrm.humanoid?.getNormalizedBoneNode('leftLowerArm' as VRMHumanBoneName);
      const hips = vrm.humanoid?.getNormalizedBoneNode('hips' as VRMHumanBoneName);

      if (!spine || !leftUpperArm || !hips) {
        if (attempts < maxAttempts) {
          timeoutId = setTimeout(positionDeskObjects, 100);
        }
        return;
      }

      const spinePos = new THREE.Vector3();
      const upperArmPos = new THREE.Vector3();
      const lowerArmPos = new THREE.Vector3();
      const hipsPos = new THREE.Vector3();

      spine.getWorldPosition(spinePos);
      leftUpperArm.getWorldPosition(upperArmPos);
      hips.getWorldPosition(hipsPos);
      if (leftLowerArm) {
        leftLowerArm.getWorldPosition(lowerArmPos);
      }

      // Validate positions are reasonable
      if (spinePos.y < 0.3 || upperArmPos.y < 0.3) {
        if (attempts < maxAttempts) {
          timeoutId = setTimeout(positionDeskObjects, 100);
        }
        return;
      }

      // Calculate desk height based on arm proportions
      // Desk should be at elbow height when arms are bent for typing
      // Elbow height ≈ shoulder height - upper arm length
      const upperArmLength = leftLowerArm
        ? upperArmPos.distanceTo(lowerArmPos)
        : (upperArmPos.y - hipsPos.y) * 0.4; // Estimate if no lower arm bone
      const elbowHeight = upperArmPos.y - upperArmLength * 0.9;
      const deskTopY = elbowHeight - 0.06; // Desk slightly below elbow

      // Desk positioned to avatar's left-front at angle
      const deskAngle = Math.PI * 0.22; // ~40 degrees
      const deskCenterX = -0.35; // To avatar's left
      const deskCenterZ = spinePos.z - 0.18; // In front of spine

      // Desk top
      const deskTop = objects.get('office-desk-top');
      if (deskTop) {
        deskTop.position.set(deskCenterX, deskTopY, deskCenterZ);
        deskTop.rotation.set(0, deskAngle, 0);
      }

      // Desk legs - from ground to desk
      const legLeft = objects.get('office-desk-leg-left');
      const legRight = objects.get('office-desk-leg-right');
      if (legLeft) {
        legLeft.position.set(deskCenterX - 0.35, deskTopY / 2, deskCenterZ + 0.15);
        legLeft.scale.set(0.05, deskTopY, 0.05);
      }
      if (legRight) {
        legRight.position.set(deskCenterX + 0.3, deskTopY / 2, deskCenterZ - 0.15);
        legRight.scale.set(0.05, deskTopY, 0.05);
      }

      // Monitor with stand - on desk
      const monitorZ = deskCenterZ - 0.45;
      const monitorX = deskCenterX - 0.16;

      // Stand base on desk
      const standBase = objects.get('office-monitor-stand-base');
      if (standBase) {
        standBase.position.set(monitorX, deskTopY + 0.03, monitorZ);
        standBase.rotation.set(0, deskAngle, 0);
      }

      // Stand neck
      const standNeck = objects.get('office-monitor-stand-neck');
      if (standNeck) {
        standNeck.position.set(monitorX, deskTopY + 0.09, monitorZ);
        standNeck.rotation.set(0, deskAngle, 0);
      }

      // Monitor panel
      const monitor = objects.get('office-monitor');
      const monitorScreen = objects.get('office-monitor-screen');
      const monitorY = deskTopY + 0.12;
      if (monitor) {
        monitor.position.set(monitorX, monitorY, monitorZ);
        monitor.rotation.set(0, deskAngle, 0);
      }
      if (monitorScreen) {
        monitorScreen.position.set(monitorX + 0.01, monitorY, monitorZ + 0.015);
        monitorScreen.rotation.set(0, deskAngle, 0);
      }

      // Keyboard - on desk surface
      const keyboard = objects.get('office-keyboard');
      const keyboardY = deskTopY + 0.03; // Just above desk surface
      if (keyboard) {
        keyboard.position.set(deskCenterX + 0.05, keyboardY, deskCenterZ + 0.08);
        keyboard.rotation.set(0, deskAngle, 0);
      }

      // Lamp - on desk
      const lampStand = objects.get('office-lamp-stand');
      const lampHead = objects.get('office-lamp-head');
      if (lampStand) {
        lampStand.position.set(deskCenterX + 0.4, deskTopY + 0.22, deskCenterZ - 0.05);
      }
      if (lampHead) {
        lampHead.position.set(deskCenterX + 0.4, deskTopY + 0.42, deskCenterZ - 0.05);
      }

      // Plant - on desk corner
      const plantPot = objects.get('office-plant-pot');
      const plantLeaves = objects.get('office-plant-leaves');
      if (plantPot) {
        plantPot.position.set(deskCenterX - 0.4, deskTopY + 0.08, deskCenterZ + 0.1);
      }
      if (plantLeaves) {
        plantLeaves.position.set(deskCenterX - 0.4, deskTopY + 0.23, deskCenterZ + 0.1);
      }
    };

    // Start with initial delay for object creation
    timeoutId = setTimeout(positionDeskObjects, 200);

    return () => clearTimeout(timeoutId);
  }, [isVRMLoaded]);

  // Apply material modifications to avatar
  useEffect(() => {
    if (!isSceneReady || !vrmRef.current || !sceneState?.materialModifications?.length) return;

    const vrm = vrmRef.current;

    sceneState.materialModifications.forEach(mod => {
      const pattern = mod.meshPattern.toLowerCase();
      let _matchCount = 0;

      vrm.scene.traverse((obj: THREE.Object3D) => {
        if (!(obj as THREE.Mesh).isMesh) return;

        const mesh = obj as THREE.Mesh;
        const meshName = (mesh.name || '').toLowerCase();
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];

        // Check if mesh name or material names match the pattern
        const matches =
          meshName.includes(pattern) ||
          materials.some(mat => (mat.name || '').toLowerCase().includes(pattern));

        if (matches) {
          materials.forEach(mat => {
            if (
              mat instanceof THREE.MeshStandardMaterial ||
              mat instanceof THREE.MeshBasicMaterial
            ) {
              if (mod.color) {
                mat.color = parseHexColor(mod.color);
              }
              if (mod.opacity !== undefined) {
                mat.opacity = mod.opacity;
                mat.transparent = mod.opacity < 1;
              }
              if (mat instanceof THREE.MeshStandardMaterial) {
                if (mod.metalness !== undefined) {
                  mat.metalness = mod.metalness;
                }
                if (mod.roughness !== undefined) {
                  mat.roughness = mod.roughness;
                }
              }
              mat.needsUpdate = true;
              _matchCount++;
            }
          });
        }
      });
    });
  }, [isSceneReady, sceneState?.materialModifications]);

  // Handle resize - use ResizeObserver to detect container size changes
  // (e.g., when live stream dock appears/disappears)
  useEffect(() => {
    const handleResize = () => {
      if (!containerRef.current || !rendererRef.current || !cameraRef.current) return;

      const width = containerRef.current.clientWidth;
      const height = containerRef.current.clientHeight;

      rendererRef.current.setSize(width, height);
      cameraRef.current.aspect = width / height;
      cameraRef.current.updateProjectionMatrix();
    };

    // Use ResizeObserver to detect container size changes (more reliable than window resize)
    const resizeObserver = new ResizeObserver(() => {
      handleResize();
    });

    if (containerRef.current) {
      resizeObserver.observe(containerRef.current);
    }

    // Also listen to window resize as fallback
    window.addEventListener('resize', handleResize);

    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  // Initialize scene once on mount
  useEffect(() => {
    const cleanup = initScene();
    animate();

    return () => {
      cancelAnimationFrame(animationFrameRef.current);
      cleanup?.();
    };
  }, []); // Run only once on mount

  // Load model when scene is ready or path changes
  useEffect(() => {
    if (sceneRef.current) {
      // Reset the guards when path actually changes
      if (currentModelPathRef.current !== modelPath) {
        currentModelPathRef.current = null;
        isLoadingRef.current = false;
        setIsVRMLoaded(false); // Reset so animation effect re-runs for new model
        // Clear error for new path (allow retry with different model)
        if (loadErrorRef.current !== modelPath) {
          loadErrorRef.current = null;
        }
      }
      loadModel();
    }
  }, [modelPath, loadModel]);

  return (
    <div
      ref={containerRef}
      className="w-full h-full absolute inset-0 relative"
      style={{ minHeight: '400px' }}
    />
  );
});

export default VRMAvatar;
