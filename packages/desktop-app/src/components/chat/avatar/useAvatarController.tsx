import { useCallback, useEffect, useState } from 'react';

type AvatarAction =
  | 'emotion'
  | 'animation'
  | 'speak'
  | 'look_at'
  | 'custom'
  | 'set_background'
  | 'set_lighting'
  | 'spawn_object'
  | 'remove_object'
  | 'modify_material';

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

interface AvatarActionEvent {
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
  };
  timestamp: number;
}

export interface SceneState {
  background: BackgroundConfig | null;
  lighting: LightingConfig | null;
  spawnedObjects: SpawnedObject[];
  materialModifications: MaterialModification[];
}

interface UseAvatarControllerResult {
  currentEmotion: AvatarEmotion;
  currentAnimation: AvatarAnimation;
  speakingText: string | null;
  isSpeaking: boolean;
  lookTarget: { x: number; y: number; z: number } | null;
  customBlendShapes: Record<string, number>;
  sceneState: SceneState;
  handleAvatarEvent: (event: AvatarActionEvent) => void;
  setEmotion: (emotion: AvatarEmotion) => void;
  setAnimation: (animation: AvatarAnimation) => void;
  speak: (text: string) => void;
  stopSpeaking: () => void;
  setBackground: (config: BackgroundConfig) => void;
  setLighting: (config: LightingConfig) => void;
  spawnObject: (obj: SpawnedObject) => void;
  removeObject: (id: string) => void;
  modifyMaterial: (mod: MaterialModification) => void;
  applySceneState: (state: SceneState) => void;
}

const DEFAULT_SCENE_STATE: SceneState = {
  background: null,
  lighting: null,
  spawnedObjects: [],
  materialModifications: [],
};

export function useAvatarController(sessionId: string): UseAvatarControllerResult {
  const [currentEmotion, setCurrentEmotion] = useState<AvatarEmotion>('neutral');
  const [currentAnimation, setCurrentAnimation] = useState<AvatarAnimation>('idle');
  const [speakingText, setSpeakingText] = useState<string | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [lookTarget, setLookTarget] = useState<{ x: number; y: number; z: number } | null>(null);
  const [customBlendShapes, setCustomBlendShapes] = useState<Record<string, number>>({});
  const [sceneState, setSceneState] = useState<SceneState>(DEFAULT_SCENE_STATE);

  // Scene modification functions
  const setBackground = useCallback((config: BackgroundConfig) => {
    setSceneState(prev => ({ ...prev, background: config }));
  }, []);

  const setLighting = useCallback((config: LightingConfig) => {
    setSceneState(prev => ({
      ...prev,
      lighting: prev.lighting ? { ...prev.lighting, ...config } : config,
    }));
  }, []);

  const spawnObject = useCallback((obj: SpawnedObject) => {
    setSceneState(prev => ({
      ...prev,
      spawnedObjects: [...prev.spawnedObjects.filter(o => o.id !== obj.id), obj],
    }));
  }, []);

  const removeObject = useCallback((id: string) => {
    setSceneState(prev => ({
      ...prev,
      spawnedObjects: prev.spawnedObjects.filter(o => o.id !== id),
    }));
  }, []);

  const modifyMaterial = useCallback((mod: MaterialModification) => {
    setSceneState(prev => ({
      ...prev,
      materialModifications: [
        ...prev.materialModifications.filter(m => m.meshPattern !== mod.meshPattern),
        mod,
      ],
    }));
  }, []);

  const applySceneState = useCallback((state: SceneState) => {
    setSceneState(state);
  }, []);

  // Handle incoming avatar action events from the tool
  const handleAvatarEvent = useCallback(
    (event: AvatarActionEvent) => {
      const {
        action,
        emotion,
        animation,
        text,
        target,
        blend_shapes,
        duration,
        background,
        lighting,
        object,
        material,
      } = event.payload;

      console.log('[useAvatarController] Received event:', event);

      switch (action) {
        case 'emotion':
          if (emotion) {
            setCurrentEmotion(emotion);
            // Auto-reset to neutral after duration
            if (duration) {
              setTimeout(() => setCurrentEmotion('neutral'), duration * 1000);
            }
          }
          break;

        case 'animation':
          if (animation) {
            setCurrentAnimation(animation);
            // Auto-reset to idle after duration
            if (duration) {
              setTimeout(() => setCurrentAnimation('idle'), duration * 1000);
            }
          }
          break;

        case 'speak':
          if (text) {
            setSpeakingText(text);
            setIsSpeaking(true);
            // TODO: Integrate with TTS service and play audio
            // For now, simulate speaking duration based on text length
            const estimatedDuration = Math.max(2, text.length / 15); // ~15 chars per second
            setTimeout(() => {
              setIsSpeaking(false);
              setSpeakingText(null);
            }, estimatedDuration * 1000);
          }
          break;

        case 'look_at':
          if (target) {
            setLookTarget(target);
          }
          break;

        case 'custom':
          if (blend_shapes) {
            setCustomBlendShapes(blend_shapes);
            // Auto-reset after duration
            if (duration) {
              setTimeout(() => setCustomBlendShapes({}), duration * 1000);
            }
          }
          break;

        case 'set_background':
          if (background) {
            setBackground(background);
          }
          break;

        case 'set_lighting':
          if (lighting) {
            setLighting(lighting);
          }
          break;

        case 'spawn_object':
          if (object) {
            spawnObject(object);
          }
          break;

        case 'remove_object':
          if (object?.id) {
            removeObject(object.id);
          }
          break;

        case 'modify_material':
          if (material) {
            modifyMaterial(material);
          }
          break;
      }
    },
    [setBackground, setLighting, spawnObject, removeObject, modifyMaterial]
  );

  // Manual control functions
  const setEmotion = useCallback((emotion: AvatarEmotion) => {
    setCurrentEmotion(emotion);
  }, []);

  const setAnimation = useCallback((animation: AvatarAnimation) => {
    setCurrentAnimation(animation);
  }, []);

  const speak = useCallback((text: string) => {
    setSpeakingText(text);
    setIsSpeaking(true);
  }, []);

  const stopSpeaking = useCallback(() => {
    setIsSpeaking(false);
    setSpeakingText(null);
  }, []);

  // Listen for avatar events from the session
  useEffect(() => {
    const handleSessionEvent = (event: CustomEvent) => {
      if (event.detail?.type === 'avatar_action') {
        handleAvatarEvent(event.detail as AvatarActionEvent);
      }
    };

    // Listen for session-specific events
    const eventName = `aglit-session-event-${sessionId}`;
    window.addEventListener(eventName as any, handleSessionEvent as any);

    // Also listen for global avatar events
    window.addEventListener('aglit-avatar-action' as any, handleSessionEvent as any);

    return () => {
      window.removeEventListener(eventName as any, handleSessionEvent as any);
      window.removeEventListener('aglit-avatar-action' as any, handleSessionEvent as any);
    };
  }, [sessionId, handleAvatarEvent]);

  return {
    currentEmotion,
    currentAnimation,
    speakingText,
    isSpeaking,
    lookTarget,
    customBlendShapes,
    sceneState,
    handleAvatarEvent,
    setEmotion,
    setAnimation,
    speak,
    stopSpeaking,
    setBackground,
    setLighting,
    spawnObject,
    removeObject,
    modifyMaterial,
    applySceneState,
  };
}

export default useAvatarController;
