import { useCallback, useEffect, useRef } from 'react';

import { VRM, VRMHumanBoneName, VRMLoaderPlugin } from '@pixiv/three-vrm';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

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
  onLoad?: () => void;
  onError?: (error: Error) => void;
}

// Use refs for frequently changing values to avoid re-renders
interface AnimationRefs {
  isSpeaking: boolean;
  audioLevel: number;
  currentAnimation: AvatarAnimation;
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

export function VRMAvatar({
  modelPath,
  emotion = 'neutral',
  animation = 'idle',
  isSpeaking = false,
  audioLevel = 0,
  onLoad,
  onError,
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

    const ambientLight = new THREE.AmbientLight(0xffffff, 0.5);
    scene.add(ambientLight);

    return () => {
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

    try {
      // Create loader with VRM plugin
      const loader = new GLTFLoader();
      loader.register(parser => new VRMLoaderPlugin(parser));

      console.log('[VRMAvatar] Loading model from:', modelPath);
      loader.load(
        modelPath,
        gltf => {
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
        (progress: ProgressEvent) => {
          if (progress.total > 0) {
            const percent = ((progress.loaded / progress.total) * 100).toFixed(0);
            console.log(`[VRMAvatar] Loading: ${percent}%`);
          }
        },
        (error: unknown) => {
          isLoadingRef.current = false;
          // Track this path as failed to prevent retry loops
          loadErrorRef.current = modelPath;
          console.error('[VRMAvatar] Error loading model:', error);
          onError?.(error as Error);
        }
      );
    } catch (error) {
      isLoadingRef.current = false;
      // Track this path as failed to prevent retry loops
      loadErrorRef.current = modelPath;
      console.error('[VRMAvatar] Failed to load model:', error);
      onError?.(error as Error);
    }
  }, [modelPath, onLoad, onError, hideBunnyEars, applyIdlePose]);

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
