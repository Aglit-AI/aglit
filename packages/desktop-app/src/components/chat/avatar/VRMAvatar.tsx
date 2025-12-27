import { useCallback, useEffect, useRef, useState } from 'react';

import { VRM, VRMHumanBoneName, VRMLoaderPlugin } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import type { SceneState } from './useAvatarController';

type AvatarEmotion = 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'thinking' | 'confused';
type AvatarAnimation =
  | 'idle'
  | 'walk'
  | 'wave'
  | 'nod'
  | 'shake_head'
  | 'thinking'
  | 'celebrate'
  | 'listening';

interface VRMAvatarProps {
  modelPath: string;
  emotion?: AvatarEmotion;
  animation?: AvatarAnimation;
  isSpeaking?: boolean;
  audioLevel?: number;
  sceneState?: SceneState;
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

  console.log('[VRMAvatar] Mobile: Applying blob URL patches');

  // 1. Disable createImageBitmap to force GLTFLoader to use ImageLoader
  if (typeof window !== 'undefined' && (window as any).createImageBitmap) {
    console.log('[VRMAvatar] Mobile: Disabling createImageBitmap');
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
  leftUpperArm: { z: 1.2 }, // Rotate down
  rightUpperArm: { z: -1.2 }, // Rotate down (opposite direction)
  // Slight bend in elbows
  leftLowerArm: { y: 0.1 },
  rightLowerArm: { y: -0.1 },
  // Slight natural spine curve
  spine: { x: 0.02 },
  chest: { x: -0.02 },
};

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

export function VRMAvatar({
  modelPath,
  emotion = 'neutral',
  animation = 'idle',
  isSpeaking = false,
  audioLevel = 0,
  sceneState,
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
  const hasLoggedAnimationRef = useRef(false);
  const hasAppliedIdlePoseRef = useRef(false);
  const [isSceneReady, setIsSceneReady] = useState(false);

  // Scene modification refs
  const ambientLightRef = useRef<THREE.AmbientLight | null>(null);
  const directionalLightRef = useRef<THREE.DirectionalLight | null>(null);
  const spawnedObjectsRef = useRef<Map<string, THREE.Object3D>>(new Map());
  const backgroundTextureRef = useRef<THREE.Texture | null>(null);
  const textureLoaderRef = useRef<THREE.TextureLoader | null>(null);
  const gltfLoaderRef = useRef<GLTFLoader | null>(null);

  // Store animation-related values in refs to avoid re-creating callbacks
  const animationValuesRef = useRef<AnimationRefs>({
    isSpeaking: isSpeaking,
    audioLevel: audioLevel,
    currentAnimation: animation,
  });

  // Keep refs in sync with props
  useEffect(() => {
    animationValuesRef.current.isSpeaking = isSpeaking;
    animationValuesRef.current.audioLevel = audioLevel;
    animationValuesRef.current.currentAnimation = animation;
  }, [isSpeaking, audioLevel, animation]);

  // Apply idle pose to bones (gets model out of T-pose)
  const applyIdlePose = useCallback((vrm: VRM) => {
    if (!vrm.humanoid) {
      console.warn('[VRMAvatar] No humanoid available for pose');
      return;
    }

    console.log('[VRMAvatar] Applying idle pose to bones');

    Object.entries(IDLE_POSE).forEach(([boneName, rotation]) => {
      // Get the bone node using VRM humanoid API
      const boneNode = vrm.humanoid.getNormalizedBoneNode(boneName as VRMHumanBoneName);
      if (boneNode) {
        // Apply rotation (additive to current rotation)
        if (rotation.x !== undefined) boneNode.rotation.x = rotation.x;
        if (rotation.y !== undefined) boneNode.rotation.y = rotation.y;
        if (rotation.z !== undefined) boneNode.rotation.z = rotation.z;
        console.log(`[VRMAvatar] Applied rotation to ${boneName}:`, rotation);
      } else {
        console.warn(`[VRMAvatar] Bone not found: ${boneName}`);
      }
    });
  }, []);

  // Initialize Three.js scene
  const initScene = useCallback(() => {
    if (!containerRef.current) {
      console.warn('[VRMAvatar] No container ref available');
      return;
    }

    const container = containerRef.current;
    const width = container.clientWidth;
    const height = container.clientHeight;

    console.log('[VRMAvatar] Initializing scene with dimensions:', { width, height });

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

    // Camera - positioned based on typical model height (~1m for this model)
    const camera = new THREE.PerspectiveCamera(35, width / height, 0.1, 1000);
    camera.position.set(0, 0.6, 1.2); // At face level, looking at face
    cameraRef.current = camera;

    // Controls
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 0.5, 0); // Look at upper body/face (model center ~0.5)
    controls.enablePan = false;
    controls.enableZoom = true;
    controls.enableRotate = true;
    controls.minDistance = 0.3;
    controls.maxDistance = 3;
    controls.update();
    controlsRef.current = controls;

    // Lighting
    const directionalLight = new THREE.DirectionalLight(0xffffff, 1);
    directionalLight.position.set(1, 1, 1).normalize();
    scene.add(directionalLight);
    directionalLightRef.current = directionalLight;

    const ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
    scene.add(ambientLight);
    ambientLightRef.current = ambientLight;

    // Initialize texture loader
    textureLoaderRef.current = new THREE.TextureLoader();

    // Initialize GLTF loader for model spawning
    gltfLoaderRef.current = new GLTFLoader();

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
      // Remove old model if exists
      if (vrmRef.current) {
        sceneRef.current?.remove(vrmRef.current.scene);
      }

      // Get VRM from userData (set by VRMLoaderPlugin)
      const vrm = gltf.userData.vrm as VRM | undefined;
      if (!vrm) {
        console.error('[VRMAvatar] VRM not found in gltf.userData');
        isLoadingRef.current = false;
        currentModelPathRef.current = null;
        onError?.(new Error('VRM not found in gltf'));
        return;
      }

      // Rotate to face camera (VRM models face +Z by default)
      vrm.scene.rotation.y = Math.PI;

      // Add to scene
      sceneRef.current?.add(vrm.scene);

      // Hide bunny ears and accessories
      hideBunnyEars(vrm.scene);

      // Store VRM reference (includes humanoid, expressionManager, etc.)
      vrmRef.current = vrm;

      // Debug: Log model info
      const box = new THREE.Box3().setFromObject(vrm.scene);
      console.log('[VRMAvatar] VRM loaded successfully:', modelPath);
      console.log('[VRMAvatar] Model bounds:', {
        min: box.min,
        max: box.max,
        center: box.getCenter(new THREE.Vector3()),
      });
      console.log('[VRMAvatar] VRM humanoid:', vrm.humanoid ? 'available' : 'not available');
      console.log(
        '[VRMAvatar] VRM expressionManager:',
        vrm.expressionManager ? 'available' : 'not available'
      );

      // Log available expressions
      if (vrm.expressionManager) {
        const expressions = vrm.expressionManager.expressions;
        console.log(
          '[VRMAvatar] Available expressions:',
          expressions.map(e => e.expressionName)
        );
      }

      // Apply idle pose to get out of T-pose
      applyIdlePose(vrm);
      hasAppliedIdlePoseRef.current = true;

      isLoadingRef.current = false;
      onLoad?.();
    },
    [modelPath, onLoad, onError, hideBunnyEars, applyIdlePose]
  );

  // Load VRM model
  const loadModel = useCallback(() => {
    if (!sceneRef.current) return;

    // Guard against redundant loads and retry loops on errors
    if (isLoadingRef.current || currentModelPathRef.current === modelPath) {
      return;
    }
    // Don't retry if we already failed loading this exact path
    if (loadErrorRef.current === modelPath) {
      return;
    }

    isLoadingRef.current = true;
    currentModelPathRef.current = modelPath;

    // Apply mobile blob URL patches (once, globally)
    applyMobilePatchesOnce();

    try {
      // Create loader with VRM plugin
      const loader = new GLTFLoader();
      loader.register(parser => new VRMLoaderPlugin(parser));

      loader.load(
        modelPath,
        handleVRMLoaded,
        (progress: ProgressEvent) => {
          if (progress.total > 0) {
            const percent = Math.round((progress.loaded / progress.total) * 100);
            onProgress?.(percent);
          }
        },
        (error: unknown) => {
          isLoadingRef.current = false;
          loadErrorRef.current = modelPath;
          console.error('[VRMAvatar] Error loading model:', error);
          onError?.(error as Error);
        }
      );
    } catch (error) {
      isLoadingRef.current = false;
      loadErrorRef.current = modelPath;
      console.error('[VRMAvatar] Failed to load model:', error);
      onError?.(error as Error);
    }
  }, [modelPath, onError, onProgress, handleVRMLoaded]);

  // Animation loop - uses refs for frequently changing values
  const animate = useCallback(() => {
    // Always schedule next frame first to keep loop running
    animationFrameRef.current = requestAnimationFrame(animate);

    // Skip rendering if scene not ready yet
    if (!rendererRef.current || !sceneRef.current || !cameraRef.current) {
      return;
    }

    // Log once when animation starts working
    if (!hasLoggedAnimationRef.current) {
      hasLoggedAnimationRef.current = true;
      console.log('[VRMAvatar] Animation loop running, rendering scene');
    }

    const delta = clockRef.current.getDelta();

    // Update VRM (handles spring bones, physics, lookAt, etc.)
    if (vrmRef.current?.update) {
      vrmRef.current.update(delta);
    }

    // Procedural animation - breathing, swaying, and subtle bone movements
    if (vrmRef.current?.scene) {
      const vrm = vrmRef.current;
      const time = clockRef.current.getElapsedTime();
      const { audioLevel: level, isSpeaking: speaking } = animationValuesRef.current;

      // Scene-level breathing motion - subtle vertical movement
      const breathingOffset = Math.sin(time * 1.5) * 0.003;

      // Audio-reactive bounce when speaking
      const audioOffset = speaking ? level * 0.01 : 0;

      vrm.scene.position.y = breathingOffset + audioOffset;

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

        // Head movement - combines idle look-around with listening pose
        if (headBone) {
          // Base idle movement
          const idleY = Math.sin(time * 0.5) * 0.05;
          const idleX = Math.sin(time * 0.3) * 0.02;

          // Listening pose: tilt head to one side, slight forward lean
          const listenTilt = listenIntensity * 0.15; // Tilt to the side
          const listenForward = listenIntensity * 0.08; // Lean forward slightly

          headBone.rotation.y = idleY * (1 - listenIntensity); // Reduce idle when listening
          headBone.rotation.x = idleX + listenForward;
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
      if (vrm.expressionManager && speaking && level > 0.1) {
        // Cycle through visemes based on time and audio level
        const visemeIndex = Math.floor((time * 8) % VISEMES.length);
        const viseme = VISEMES[visemeIndex];
        const intensity = Math.min(1, level * 2);

        // Reset all visemes first
        VISEMES.forEach(v => {
          vrm.expressionManager?.setValue(v, 0);
        });

        // Apply current viseme
        vrm.expressionManager?.setValue(viseme, intensity);
      } else if (vrm.expressionManager && !speaking) {
        // Reset visemes when not speaking
        VISEMES.forEach(v => {
          vrm.expressionManager?.setValue(v, 0);
        });
      }

      // Natural blinking
      if (vrm.expressionManager) {
        const blinkTime = time % 4; // Blink every ~4 seconds
        const blinkIntensity = blinkTime < 0.15 ? Math.sin((blinkTime / 0.15) * Math.PI) : 0;
        vrm.expressionManager.setValue('blink', blinkIntensity);
      }
    }

    controlsRef.current?.update();
    rendererRef.current.render(sceneRef.current, cameraRef.current);
  }, []); // No deps - uses refs for changing values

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

    console.log('[VRMAvatar] Applied emotion:', emotion, emotionShapes);
  }, [emotion]);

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
      console.log('[VRMAvatar] Applied background color:', color);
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
          console.log('[VRMAvatar] Applied background image');
        },
        undefined,
        error => {
          console.error('[VRMAvatar] Failed to load background image:', error);
        }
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
      console.log('[VRMAvatar] Applied ambient lighting:', ambient);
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
      console.log('[VRMAvatar] Applied directional lighting:', directional);
    }
  }, [isSceneReady, sceneState?.lighting]);

  // Apply spawned objects
  useEffect(() => {
    if (!isSceneReady || !sceneRef.current || !sceneState) return;

    const scene = sceneRef.current;
    const currentObjects = spawnedObjectsRef.current;
    const desiredObjects = new Map(sceneState.spawnedObjects.map(obj => [obj.id, obj]));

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
        console.log('[VRMAvatar] Removed object:', id);
      }
    });

    // Add or update objects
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

      // Create new object
      let geometry: THREE.BufferGeometry | null = null;
      let mesh: THREE.Mesh | null = null;

      switch (objConfig.type) {
        case 'box':
          geometry = new THREE.BoxGeometry(1, 1, 1);
          break;
        case 'sphere':
          geometry = new THREE.SphereGeometry(0.5, 32, 32);
          break;
        case 'cylinder':
          geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 32);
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
                console.log('[VRMAvatar] Spawned model:', id);
              },
              undefined,
              error => {
                console.error('[VRMAvatar] Failed to load model:', objConfig.modelUrl, error);
              }
            );
          }
          return; // Model loading is async
      }

      if (geometry) {
        const materialOptions: THREE.MeshStandardMaterialParameters = {
          color: objConfig.color ? parseHexColor(objConfig.color) : 0x888888,
        };

        // Load texture if provided
        if (objConfig.texture && textureLoaderRef.current) {
          const texture = textureLoaderRef.current.load(objConfig.texture);
          materialOptions.map = texture;
        }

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
        console.log('[VRMAvatar] Spawned object:', id, objConfig.type);
      }
    });
  }, [isSceneReady, sceneState?.spawnedObjects]);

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

      console.log(`[VRMAvatar] Modified ${matchCount} materials matching "${pattern}"`);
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
}

export default VRMAvatar;
