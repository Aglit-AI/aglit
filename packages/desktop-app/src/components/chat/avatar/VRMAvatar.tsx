import { getAssetPath } from '@/utils/assets';

import { memo, useCallback, useEffect, useRef, useState } from 'react';

import { VRM, VRMHumanBoneName, VRMLoaderPlugin } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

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

interface VRMAvatarProps {
  modelPath: string;
  emotion?: AvatarEmotion;
  animation?: AvatarAnimation;
  isSpeaking?: boolean;
  audioLevel?: number;
  sceneState?: SceneState;
  /** Ref to current mimic frame data (updated at 30fps without triggering re-render) */
  mimicFrameRef?: React.RefObject<MotionFrame | null>;
  onLoad?: () => void;
  onError?: (error: Error) => void;
  /** Progress callback for loading (0-100) */
  onProgress?: (percent: number) => void;
}

// Use refs for frequently changing values to avoid re-renders
interface AnimationRefs {
  isSpeaking: boolean;
  audioLevel: number;
  currentAnimation: AvatarAnimation;
}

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
 * make avatar mode instant. Also preloads the greeting animation in parallel.
 */
export async function preloadVRM(modelPath: string): Promise<boolean> {
  // Start loading animations in parallel (don't await)
  const greetingPromise = preloadAnimation('greeting');
  const idlePromise = preloadAnimation('idle');

  if (vrmCache.has(modelPath)) {
    // VRM already cached, just wait for animations
    await Promise.all([greetingPromise, idlePromise]);
    return true;
  }

  // Check if already loading
  const existingPromise = vrmLoadPromises.get(modelPath);
  if (existingPromise) {
    const result = await existingPromise;
    await Promise.all([greetingPromise, idlePromise]);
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

        // Rotate VRM to face camera (VRM models face +Z by default)
        vrm.scene.rotation.y = Math.PI;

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

  // Wait for animations too
  await Promise.all([greetingPromise, idlePromise]);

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
const ANIMATION_FILES: Record<string, string> = {
  idle: 'models/idle.fbx',
  walk: 'models/walking.fbx',
  walking: 'models/walking.fbx',
  greeting: 'models/greeting.fbx',
  wave: 'models/greeting.fbx',
  running: 'models/running.fbx',
  typing: 'models/typing.fbx',
  sit_to_type: 'models/sit-to-type.fbx',
  type_to_sit: 'models/type-to-sit.fbx',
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

// Viseme mapping for lip sync (v3 uses lowercase)
const VISEMES = ['aa', 'ih', 'ou', 'ee', 'oh'];

// Helper to parse hex color string to THREE.Color
function parseHexColor(hex: string): THREE.Color {
  // Remove # prefix if present, handle 0x prefix
  const cleanHex = hex.replace(/^#/, '').replace(/^0x/i, '');
  return new THREE.Color(parseInt(cleanHex, 16));
}

export const VRMAvatar = memo(function VRMAvatar({
  modelPath,
  emotion = 'neutral',
  animation = 'idle',
  isSpeaking = false,
  audioLevel = 0,
  sceneState,
  mimicFrameRef,
  onLoad,
  onError,
  onProgress,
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

  // Scene modification refs
  const ambientLightRef = useRef<THREE.AmbientLight | null>(null);
  const directionalLightRef = useRef<THREE.DirectionalLight | null>(null);
  const spawnedObjectsRef = useRef<Map<string, THREE.Object3D>>(new Map());
  const backgroundTextureRef = useRef<THREE.Texture | null>(null);
  const textureLoaderRef = useRef<THREE.TextureLoader | null>(null);
  const gltfLoaderRef = useRef<GLTFLoader | null>(null);

  // Mixamo animation refs
  const mixerRef = useRef<THREE.AnimationMixer | null>(null);
  const currentActionRef = useRef<THREE.AnimationAction | null>(null);
  const fbxLoaderRef = useRef<FBXLoader | null>(null);
  const loadedAnimationsRef = useRef<Map<string, THREE.AnimationClip>>(new Map());

  // Deferred object creation queue
  const objectCreationQueueRef = useRef<{ id: string; config: any }[]>([]);
  const objectCreationFrameRef = useRef<number>(0);

  // Store animation-related values in refs to avoid re-creating callbacks
  const animationValuesRef = useRef<AnimationRefs>({
    isSpeaking: isSpeaking,
    audioLevel: audioLevel,
    currentAnimation: animation,
  });

  // Smoothed audio level for avatar movement (prevents jerky bouncing)
  const smoothedAudioLevelRef = useRef(0);

  // Keep refs in sync with props
  useEffect(() => {
    animationValuesRef.current.isSpeaking = isSpeaking;
    animationValuesRef.current.audioLevel = audioLevel;
    animationValuesRef.current.currentAnimation = animation;
  }, [isSpeaking, audioLevel, animation]);

  // Apply idle pose to bones (gets model out of T-pose)
  const applyIdlePose = useCallback((vrm: VRM) => {
    if (!vrm.humanoid) return;

    Object.entries(IDLE_POSE).forEach(([boneName, rotation]) => {
      // Get the bone node using VRM humanoid API
      const boneNode = vrm.humanoid.getNormalizedBoneNode(boneName as VRMHumanBoneName);
      if (boneNode) {
        // Apply rotation (additive to current rotation)
        if (rotation.x !== undefined) boneNode.rotation.x = rotation.x;
        if (rotation.y !== undefined) boneNode.rotation.y = rotation.y;
        if (rotation.z !== undefined) boneNode.rotation.z = rotation.z;
      }
    });
  }, []);

  // Initialize Three.js scene
  const initScene = useCallback(() => {
    if (!containerRef.current) return;

    const container = containerRef.current;
    const width = container.clientWidth;
    const height = container.clientHeight;

    // Renderer
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setSize(width, height);
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(renderer.domElement);
    rendererRef.current = renderer;

    // Scene
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1e293b); // slate-800 for visibility
    sceneRef.current = scene;

    // Camera - positioned to show avatar face with desk/computer visible to the left
    // Desk is angled at avatar's left, camera from front-right captures both
    const camera = new THREE.PerspectiveCamera(35, width / height, 0.1, 1000);
    camera.position.set(0.7, 1.1, 1.8); // Front-right, looking at face
    cameraRef.current = camera;

    // Controls
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 1.0, 0); // Look at avatar's face/upper body
    controls.enablePan = false;
    controls.enableZoom = true;
    controls.enableRotate = true;
    controls.minDistance = 0.3;
    controls.maxDistance = 3;
    controls.update();
    controlsRef.current = controls;

    // Lighting - brighter for better avatar visibility
    const directionalLight = new THREE.DirectionalLight(0xffffff, 1.2);
    directionalLight.position.set(1, 2, 1);
    scene.add(directionalLight);
    directionalLightRef.current = directionalLight;

    // Add fill light from the other side
    const fillLight = new THREE.DirectionalLight(0xffffff, 0.5);
    fillLight.position.set(-1, 1, 0.5);
    scene.add(fillLight);

    const ambientLight = new THREE.AmbientLight(0xffffff, 0.7);
    scene.add(ambientLight);
    ambientLightRef.current = ambientLight;

    // Initialize texture loader
    textureLoaderRef.current = new THREE.TextureLoader();

    // Initialize GLTF loader for model spawning
    const loader = new GLTFLoader();
    loader.register(parser => new VRMLoaderPlugin(parser));
    gltfLoaderRef.current = loader;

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
    };
  }, []);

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

  // Handle successful VRM load (shared between desktop and mobile paths)
  const handleVRMLoaded = useCallback(
    (gltf: any) => {
      console.log('[VRMAvatar] handleVRMLoaded called');
      // Get VRM from userData (set by VRMLoaderPlugin)
      const vrm = gltf.userData.vrm as VRM | undefined;
      if (!vrm) {
        console.error('[VRMAvatar] VRM not found in gltf userData');
        isLoadingRef.current = false;
        currentModelPathRef.current = null;
        onError?.(new Error('VRM not found in gltf'));
        return;
      }
      console.log('[VRMAvatar] VRM found, starting deferred setup');

      // Defer heavy operations to avoid blocking UI
      // Use setTimeout to yield to the main thread between operations
      setTimeout(() => {
        console.log('[VRMAvatar] Step 1: Adding to scene');
        // Remove old model if exists
        if (vrmRef.current) {
          sceneRef.current?.remove(vrmRef.current.scene);
        }

        // Rotate to face camera (VRM models face +Z by default)
        vrm.scene.rotation.y = Math.PI;

        // Add to scene
        sceneRef.current?.add(vrm.scene);

        // Store VRM reference
        vrmRef.current = vrm;

        setTimeout(() => {
          console.log('[VRMAvatar] Step 2: Hiding accessories');
          // Hide bunny ears and accessories (deferred)
          hideBunnyEars(vrm.scene);

          setTimeout(() => {
            console.log('[VRMAvatar] Step 3: Applying pose and camera');
            // Apply idle pose to get out of T-pose (deferred)
            applyIdlePose(vrm);
            hasAppliedIdlePoseRef.current = true;

            // Adjust camera AFTER pose is applied using bone positions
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

              cameraRef.current.position.set(0, targetY, cameraDistance);
              controlsRef.current.target.set(0, targetY, 0);
              cameraRef.current.aspect = aspect;
              cameraRef.current.updateProjectionMatrix();
              controlsRef.current.update();
            }

            console.log('[VRMAvatar] Step 4: Camera setup complete');
            isLoadingRef.current = false;
            setIsVRMLoaded(true);

            // Check if greeting animation is already in global cache
            const cachedGreeting = getCachedAnimation('greeting');
            if (cachedGreeting) {
              // Use cached animation directly
              loadedAnimationsRef.current.set('greeting', cachedGreeting);
            } else {
              // Start loading greeting animation in background (don't block onLoad)
              const greetingUrl = getAnimationUrl('greeting');
              if (greetingUrl) {
                if (!fbxLoaderRef.current) {
                  fbxLoaderRef.current = new FBXLoader();
                }
                // Load asynchronously - don't block avatar display
                fbxLoaderRef.current.load(
                  greetingUrl,
                  fbx => {
                    const clip = loadMixamoAnimation(fbx, vrm);
                    if (clip) {
                      loadedAnimationsRef.current.set('greeting', clip);
                      // Also add to global cache for next time
                      setCachedAnimation('greeting', clip);
                    }
                  },
                  undefined,
                  () => {
                    // Animation load failed - will use procedural animation
                  }
                );
              }
            }

            // Call onLoad immediately - don't wait for animation
            console.timeEnd('[VRMAvatar] Total load time');
            console.log('[VRMAvatar] Calling onLoad - avatar ready');
            onLoad?.();
          }, 0);
        }, 0);
      }, 0);
    },
    [onLoad, onError, hideBunnyEars, applyIdlePose]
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
      console.log('[VRMAvatar] Model already loaded, calling onLoad');
      onLoad?.();
      return;
    }
    // Don't retry if we already failed loading this exact path
    if (loadErrorRef.current === modelPath) {
      return;
    }

    console.time('[VRMAvatar] Total load time');
    isLoadingRef.current = true;
    currentModelPathRef.current = modelPath;

    // Check cache first - instant load if available
    const cached = getCachedVRM(modelPath);
    if (cached) {
      console.log('[VRMAvatar] Using cached VRM');
      onProgress?.(100);
      // Clone the VRM scene so we don't share state between instances
      // But reuse the same VRM instance for now (cloning VRM is complex)
      handleVRMLoaded(cached.gltf);
      return;
    }
    console.log('[VRMAvatar] Loading VRM from network:', modelPath);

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
            vrm.scene.rotation.y = Math.PI;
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

  // Animation loop - uses refs for frequently changing values
  const animate = useCallback(() => {
    // Always schedule next frame first to keep loop running
    animationFrameRef.current = requestAnimationFrame(animate);

    // Skip rendering if scene not ready yet
    if (!rendererRef.current || !sceneRef.current || !cameraRef.current) {
      return;
    }

    const delta = clockRef.current.getDelta();

    // Update VRM LookAt - make avatar look at camera for eye contact
    if (vrmRef.current?.lookAt && cameraRef.current) {
      // Set the lookAt target to the camera position for eye contact
      vrmRef.current.lookAt.target = cameraRef.current;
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

      // Scene-level breathing motion - subtle vertical movement
      const breathingOffset = Math.sin(time * 1.5) * 0.003;

      // Smooth the audio level to prevent jerky bouncing
      // Use exponential smoothing: new = old + alpha * (target - old)
      const targetAudioLevel = speaking ? level : 0;
      const smoothingFactor = 0.15; // Lower = smoother but slower response
      smoothedAudioLevelRef.current +=
        smoothingFactor * (targetAudioLevel - smoothedAudioLevelRef.current);

      // Audio-reactive movement when speaking - use smoothed level with reduced intensity
      // Only apply subtle head/shoulder movement instead of whole-body bounce
      const smoothedLevel = smoothedAudioLevelRef.current;

      // Keep scene position stable - no vertical bounce
      vrm.scene.position.y = breathingOffset;

      // Bone-level procedural animation for idle
      if (vrm.humanoid && hasAppliedIdlePoseRef.current) {
        const headBone = vrm.humanoid.getNormalizedBoneNode('head' as VRMHumanBoneName);
        const neckBone = vrm.humanoid.getNormalizedBoneNode('neck' as VRMHumanBoneName);
        const spineBone = vrm.humanoid.getNormalizedBoneNode('spine' as VRMHumanBoneName);
        const leftShoulderBone = vrm.humanoid.getNormalizedBoneNode(
          'leftShoulder' as VRMHumanBoneName
        );
        const rightShoulderBone = vrm.humanoid.getNormalizedBoneNode(
          'rightShoulder' as VRMHumanBoneName
        );

        // Periodic listening pose - every 8 seconds, hold for 3 seconds
        const listenCycle = time % 8;
        const isListening = listenCycle > 5; // Listen during last 3 seconds of cycle
        const listenIntensity = isListening
          ? Math.sin(((listenCycle - 5) / 3) * Math.PI) // Smooth in and out
          : 0;

        // Head movement - combines idle look-around with listening pose and speaking animation
        if (headBone) {
          // Base idle movement
          const idleY = Math.sin(time * 0.5) * 0.05;
          const idleX = Math.sin(time * 0.3) * 0.02;

          // Listening pose: tilt head to one side, slight forward lean
          const listenTilt = listenIntensity * 0.15; // Tilt to the side
          const listenForward = listenIntensity * 0.08; // Lean forward slightly

          // Speaking animation: subtle nod using smoothed audio level
          const speakingNod = speaking ? smoothedLevel * 0.03 : 0; // Subtle forward nod
          const speakingTilt = speaking ? Math.sin(time * 3) * smoothedLevel * 0.02 : 0; // Gentle side-to-side

          headBone.rotation.y = idleY * (1 - listenIntensity) + speakingTilt;
          headBone.rotation.x = idleX + listenForward + speakingNod;
          headBone.rotation.z = listenTilt; // Side tilt for listening
        }

        // Neck follows head slightly during listening
        if (neckBone) {
          neckBone.rotation.z = listenIntensity * 0.05;
          neckBone.rotation.x = listenIntensity * 0.03;
        }

        // Breathing affects spine/chest
        if (spineBone) {
          spineBone.rotation.x = 0.02 + Math.sin(time * 1.5) * 0.01;
        }

        // Subtle shoulder movement - one shoulder raises slightly when listening
        if (leftShoulderBone) {
          leftShoulderBone.rotation.z = Math.sin(time * 1.5) * 0.01 + listenIntensity * 0.03;
        }
        if (rightShoulderBone) {
          rightShoulderBone.rotation.z = -Math.sin(time * 1.5) * 0.01;
        }
      }

      // Apply lip sync when speaking using expressions (v3 API uses expressionManager)
      // Start immediately when speaking=true (no audio level threshold to avoid delay)
      if (vrm.expressionManager && speaking) {
        // Cycle through visemes based on time
        const visemeIndex = Math.floor((time * 8) % VISEMES.length);
        const viseme = VISEMES[visemeIndex];
        // Use audio level to modulate intensity, but ensure minimum movement when speaking
        // This prevents delay from waiting for audio level to ramp up
        const baseIntensity = 0.15; // Subtle minimum when speaking
        const audioIntensity = Math.min(0.7, level * 2.5);
        const intensity = Math.max(baseIntensity, audioIntensity);

        // Reset all visemes first
        VISEMES.forEach(v => {
          vrm.expressionManager?.setValue(v, 0);
        });

        // Apply current viseme
        vrm.expressionManager?.setValue(viseme, intensity);
      } else if (vrm.expressionManager) {
        // Reset visemes when not speaking
        VISEMES.forEach(v => {
          vrm.expressionManager?.setValue(v, 0);
        });
      }

      // Natural blinking (only when not mimicking)
      if (vrm.expressionManager && !mimicFrameRef?.current?.face) {
        const blinkTime = time % 4; // Blink every ~4 seconds
        const blinkIntensity = blinkTime < 0.15 ? Math.sin((blinkTime / 0.15) * Math.PI) : 0;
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
      // No FBX file for this animation, use procedural animation
      if (currentActionRef.current) {
        currentActionRef.current.fadeOut(0.5);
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
        currentActionRef.current.fadeOut(0.5);
      }

      const action = mixerRef.current.clipAction(clip);
      action.reset();

      // Some animations should play once (not loop)
      const oneTimeAnimations = ['greeting', 'wave', 'nod', 'shake_head', 'celebrate'];
      if (oneTimeAnimations.includes(animation)) {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      }

      action.fadeIn(0.5);
      action.play();
      currentActionRef.current = action;
    }
  }, [animation, isSceneReady, isVRMLoaded]);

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
          // Load GLTF model
          if (objConfig.modelUrl && gltfLoaderRef.current) {
            gltfLoaderRef.current.load(
              objConfig.modelUrl,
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
                scene.add(model);
                currentObjects.set(id, model);
              },
              undefined,
              undefined
            );
          }
          return; // Model loading is async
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

        scene.add(mesh);
        currentObjects.set(id, mesh);
      }
    },
    []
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
  }, [isSceneReady, sceneState?.spawnedObjects, processObjectQueue]);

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
      const deskTopY = elbowHeight - 0.02; // Desk slightly below elbow

      // Desk positioned to avatar's left-front at angle
      const deskAngle = Math.PI * 0.22; // ~40 degrees
      const deskCenterX = -0.35; // To avatar's left
      const deskCenterZ = spinePos.z - 0.4; // In front of spine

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
      const monitorZ = deskCenterZ - 0.12;
      const monitorX = deskCenterX - 0.08;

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
      const monitorY = deskTopY + 0.25;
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
      let matchCount = 0;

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
              matchCount++;
            }
          });
        }
      });
    });
  }, [isSceneReady, sceneState?.materialModifications]);

  // Handle resize
  useEffect(() => {
    const handleResize = () => {
      if (!containerRef.current || !rendererRef.current || !cameraRef.current) return;

      const width = containerRef.current.clientWidth;
      const height = containerRef.current.clientHeight;

      rendererRef.current.setSize(width, height);
      cameraRef.current.aspect = width / height;
      cameraRef.current.updateProjectionMatrix();
    };

    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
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
      className="w-full h-full absolute inset-0"
      style={{ minHeight: '400px' }}
    />
  );
});

export default VRMAvatar;
