import { useCallback, useEffect, useRef, useState } from 'react';
import type { P1AvatarInput, P1SystemInput } from '@aglit-ai/types';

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
  | 'modify_material'
  | 'mimic';

type AvatarEmotion = 'neutral' | 'happy' | 'sad' | 'angry' | 'surprised' | 'thinking' | 'confused';
export type AvatarAnimation =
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
  | 'running';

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

/**
 * A single frame of motion capture data (from MediaPipe + Kalidokit)
 */
export interface MotionFrame {
  /** Timestamp in milliseconds from recording start */
  t: number;
  /** Face blendshapes (52 ARKit-compatible values, 0-1) */
  face?: Record<string, number>;
  /** Body pose bone rotations (quaternions as [x,y,z,w]) */
  pose?: Record<string, [number, number, number, number]>;
  /** Left hand bone rotations */
  leftHand?: Record<string, [number, number, number, number]>;
  /** Right hand bone rotations */
  rightHand?: Record<string, [number, number, number, number]>;
}

/**
 * Motion recording data for playback
 */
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

/**
 * Mimic session configuration from avatar_mimic_request event
 */
export interface MimicRequest {
  streamId: string;
  recordingId?: string;
  facingMode: 'user' | 'environment';
  trackFace: boolean;
  trackPose: boolean;
  trackHands: boolean;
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

/** Tool categories that should trigger computer/typing animations */
type ComputerToolCategory = 'terminal' | 'browser' | 'desktop' | 'app';

/** State of tool execution for animation purposes */
interface ToolExecutionAnimationState {
  isActive: boolean;
  category: ComputerToolCategory | null;
  phase: 'walking' | 'sitting' | 'typing' | 'standing' | null;
}

interface UseAvatarControllerResult {
  currentEmotion: AvatarEmotion;
  currentAnimation: AvatarAnimation;
  speakingText: string | null;
  isSpeaking: boolean;
  lookTarget: { x: number; y: number; z: number } | null;
  customBlendShapes: Record<string, number>;
  sceneState: SceneState;
  // Tool execution animation state
  toolExecutionState: ToolExecutionAnimationState;
  // Current tool reason (from tool_start event)
  currentToolReason: string | null;
  // Mimic state
  mimicRequest: MimicRequest | null;
  isMimicking: boolean;
  mimicFrameRef: React.RefObject<MotionFrame | null>;
  playbackRecording: MotionRecording | null;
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
  restoreSceneState: (persistedState: SceneState | null | undefined) => void;
  // Mimic controls
  updateMimicFrame: (frame: MotionFrame) => void;
  stopMimic: () => void;
  // Animation callbacks
  onAnimationComplete: (animation: AvatarAnimation) => void;
}

const DEFAULT_SCENE_STATE: SceneState = {
  background: null,
  lighting: null,
  spawnedObjects: [],
  materialModifications: [],
};

const DEFAULT_TOOL_EXECUTION_STATE: ToolExecutionAnimationState = {
  isActive: false,
  category: null,
  phase: null,
};

/** Check if a tool name belongs to a computer-related category */
function getComputerToolCategory(toolName: string): ComputerToolCategory | null {
  if (!toolName) return null;
  const lowerName = toolName.toLowerCase();
  if (lowerName.startsWith('p1_terminal') || lowerName.includes('terminal')) return 'terminal';
  if (lowerName.startsWith('p1_browser') || lowerName.includes('browser')) return 'browser';
  if (lowerName.startsWith('p1_desktop') || lowerName.includes('desktop')) return 'desktop';
  if (lowerName.startsWith('p1_app_') || lowerName.includes('app_')) return 'app';
  return null;
}

// Animation priorities - higher priority animations can interrupt lower ones
const ANIMATION_PRIORITY: Record<AvatarAnimation, number> = {
  greeting: 100, // Highest - entrance animation
  wave: 90,
  celebrate: 80,
  typing: 70, // Tool execution
  walking: 60,
  walk: 60,
  running: 60,
  thinking: 40,
  listening: 30,
  nod: 20,
  shake_head: 20,
  idle: 10, // Lowest - default fallback
};

// Minimum duration before allowing animation change (ms)
const MIN_ANIMATION_DURATION = 800;

export function useAvatarController(sessionId?: string): UseAvatarControllerResult {
  const [currentEmotion, setCurrentEmotion] = useState<AvatarEmotion>('neutral');
  // Start with 'idle' - wave/greeting is triggered by ${action:wave} marker in intro phrase
  const [currentAnimation, setCurrentAnimationInternal] = useState<AvatarAnimation>('idle');
  const [speakingText, setSpeakingText] = useState<string | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [lookTarget, setLookTarget] = useState<{ x: number; y: number; z: number } | null>(null);
  const [customBlendShapes, setCustomBlendShapes] = useState<Record<string, number>>({});
  const [sceneState, setSceneState] = useState<SceneState>(DEFAULT_SCENE_STATE);

  // Tool execution animation state
  const [toolExecutionState, setToolExecutionState] = useState<ToolExecutionAnimationState>(
    DEFAULT_TOOL_EXECUTION_STATE
  );
  const toolExecutionTimersRef = useRef<NodeJS.Timeout[]>([]);

  // Current tool reason (from tool_start event) - shown in dialog and spoken
  // Persists until next content replaces it (game-style dialog)
  const [currentToolReason, setCurrentToolReason] = useState<string | null>(null);

  // Mimic state - use ref for high-frequency updates (30fps)
  const [mimicRequest, setMimicRequest] = useState<MimicRequest | null>(null);
  const [isMimicking, setIsMimicking] = useState(false);
  const [playbackRecording, setPlaybackRecording] = useState<MotionRecording | null>(null);
  const mimicFrameRef = useRef<MotionFrame | null>(null);

  // Animation queue system - prevents rapid animation switching
  const animationStartTimeRef = useRef<number>(Date.now());
  const pendingAnimationRef = useRef<AvatarAnimation | null>(null);
  const animationTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const currentAnimationRef = useRef<AvatarAnimation>(currentAnimation);

  // Keep ref in sync with state
  currentAnimationRef.current = currentAnimation;

  // Queued animation setter that respects priorities and minimum duration
  const setCurrentAnimation = useCallback((newAnimation: AvatarAnimation) => {
    const now = Date.now();
    const elapsed = now - animationStartTimeRef.current;
    const current = currentAnimationRef.current;
    const currentPriority = ANIMATION_PRIORITY[current] ?? 0;
    const newPriority = ANIMATION_PRIORITY[newAnimation] ?? 0;

    // Same animation - no change needed
    if (newAnimation === current) {
      pendingAnimationRef.current = null;
      return;
    }

    // High priority animations can interrupt immediately
    if (newPriority > currentPriority) {
      if (animationTimeoutRef.current) {
        clearTimeout(animationTimeoutRef.current);
        animationTimeoutRef.current = null;
      }
      pendingAnimationRef.current = null;
      animationStartTimeRef.current = now;
      setCurrentAnimationInternal(newAnimation);
      return;
    }

    // If minimum duration hasn't passed, queue the animation
    if (elapsed < MIN_ANIMATION_DURATION) {
      pendingAnimationRef.current = newAnimation;

      // Set timeout to apply pending animation after minimum duration
      if (!animationTimeoutRef.current) {
        const remaining = MIN_ANIMATION_DURATION - elapsed;
        animationTimeoutRef.current = setTimeout(() => {
          animationTimeoutRef.current = null;
          const pending = pendingAnimationRef.current;
          if (pending && pending !== currentAnimationRef.current) {
            pendingAnimationRef.current = null;
            animationStartTimeRef.current = Date.now();
            setCurrentAnimationInternal(pending);
          }
        }, remaining);
      }
      return;
    }

    // Minimum duration passed, apply immediately
    if (animationTimeoutRef.current) {
      clearTimeout(animationTimeoutRef.current);
      animationTimeoutRef.current = null;
    }
    pendingAnimationRef.current = null;
    animationStartTimeRef.current = now;
    setCurrentAnimationInternal(newAnimation);
  }, []); // No dependencies - uses refs for current values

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

  // Restore scene state from persisted data (called when session is loaded)
  const restoreSceneState = useCallback((persistedState: SceneState | null | undefined) => {
    if (!persistedState) return;
    setSceneState(prev => ({
      background: persistedState.background ?? prev.background,
      lighting: persistedState.lighting ?? prev.lighting,
      spawnedObjects: persistedState.spawnedObjects ?? prev.spawnedObjects,
      materialModifications: persistedState.materialModifications ?? prev.materialModifications,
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

  // Mimic control functions
  const updateMimicFrame = useCallback((frame: MotionFrame) => {
    // Use ref for high-frequency updates to avoid re-renders
    mimicFrameRef.current = frame;
  }, []);

  const stopMimic = useCallback(() => {
    setMimicRequest(null);
    setIsMimicking(false);
    setPlaybackRecording(null);
    mimicFrameRef.current = null;
  }, []);

  // Clear all tool execution timers
  const clearToolExecutionTimers = useCallback(() => {
    toolExecutionTimersRef.current.forEach(timer => clearTimeout(timer));
    toolExecutionTimersRef.current = [];
  }, []);

  // Start tool execution animation sequence: go straight to typing (walking disabled for now)
  const startToolExecutionAnimation = useCallback(
    (category: ComputerToolCategory) => {
      // Clear any existing timers
      clearToolExecutionTimers();

      // Skip walking animation - go straight to typing
      setToolExecutionState({
        isActive: true,
        category,
        phase: 'typing',
      });
      setCurrentAnimation('typing');
    },
    [clearToolExecutionTimers]
  );

  // End tool execution animation - return to idle
  const endToolExecutionAnimation = useCallback(() => {
    // Clear any existing timers
    clearToolExecutionTimers();

    // Reset state and return to idle (animation will crossfade)
    setToolExecutionState(DEFAULT_TOOL_EXECUTION_STATE);
    setCurrentAnimation('idle');
  }, [clearToolExecutionTimers]);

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
      const detail = event.detail;
      if (!detail) return;

      switch (detail.type) {
        case 'avatar_action':
          handleAvatarEvent(detail as AvatarActionEvent);
          break;

        case 'avatar_mimic_request':
          // Start mimic capture
          setMimicRequest({
            streamId: detail.streamId,
            recordingId: detail.recordingId,
            facingMode: detail.facingMode || 'user',
            trackFace: detail.trackFace ?? true,
            trackPose: detail.trackPose ?? true,
            trackHands: detail.trackHands ?? true,
          });
          setIsMimicking(true);
          break;

        case 'avatar_mimic_stop':
          // Stop mimic capture
          stopMimic();
          break;

        case 'avatar_mimic_data':
          // Received tracking data from capture component
          if (detail.frame) {
            mimicFrameRef.current = detail.frame as MotionFrame;
          }
          break;

        case 'avatar_mimic_playback':
          // Start playing back a recording
          setPlaybackRecording(detail.recording as MotionRecording);
          setIsMimicking(true);
          break;

        case 'tool_start': {
          // Check if this is a computer-related tool
          const toolName = detail.data?.toolName || detail.data?.name || '';
          console.log('[useAvatarController] tool_start received:', {
            toolName,
            arguments: detail.data?.arguments,
            displayName: detail.data?.displayName,
            x_aglit_tool_reason:
              detail.data?.arguments?.x_aglit_tool_reason || detail.data?.x_aglit_tool_reason,
          });
          const category = getComputerToolCategory(toolName);
          if (category && !toolExecutionState.isActive) {
            startToolExecutionAnimation(category);
          }
          // Extract tool reason - prefer explicit reason, fall back to displayName or generated
          const args = detail.data?.arguments || {};

          // For speech tools, show the actual spoken content instead of tool_reason
          // This ensures the chatbox shows what's actually spoken
          let reason: string | undefined;
          if (toolName === 'p1_system') {
            const systemArgs = args as Partial<P1SystemInput>;
            if (systemArgs.action === 'finalize' && 'finalMessage' in systemArgs) {
              reason = systemArgs.finalMessage;
            }
          } else if (toolName === 'p1_avatar') {
            const avatarArgs = args as Partial<P1AvatarInput>;
            if (avatarArgs.action === 'speak' && avatarArgs.text) {
              reason = avatarArgs.text;
            }
          }
          // Fall back to tool_reason for other tools
          if (!reason) {
            reason = args.x_aglit_tool_reason || detail.data?.x_aglit_tool_reason;
          }

          // Generate a natural-sounding default reason if none provided
          if (!reason || typeof reason !== 'string') {
            const displayName = detail.data?.displayName;
            if (displayName && typeof displayName === 'string') {
              reason = displayName;
            } else if (toolName.includes('browser') || toolName.includes('navigate')) {
              // Browser navigation - use URL if available
              const url = args.url;
              if (url && typeof url === 'string') {
                try {
                  const hostname = new URL(url).hostname.replace('www.', '');
                  reason = `Let me open ${hostname}...`;
                } catch {
                  reason = 'Let me navigate there...';
                }
              } else {
                reason = 'Opening the browser...';
              }
            } else if (toolName.includes('terminal') || toolName.includes('shell')) {
              reason = 'Running a command...';
            } else if (toolName.includes('file') || toolName.includes('write')) {
              reason = 'Working on that file...';
            } else if (toolName.includes('desktop') || toolName.includes('app')) {
              reason = 'Working on the desktop...';
            } else if (toolName) {
              // Humanize tool name as fallback
              const humanized = toolName
                .replace(/^p1_/, '')
                .replace(/_/g, ' ')
                .replace(/\b\w/g, (c: string) => c.toUpperCase());
              reason = `${humanized}...`;
            }
          }

          if (reason && typeof reason === 'string') {
            console.log('[useAvatarController] Setting currentToolReason:', reason);
            setCurrentToolReason(reason);
          }
          break;
        }

        case 'tool_complete':
        case 'tool_error': {
          // End animation if we were in tool execution mode
          if (toolExecutionState.isActive) {
            endToolExecutionAnimation();
          }
          // Don't clear tool reason - let it persist until next content replaces it
          // (game-style dialog that stays until overridden)
          break;
        }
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
      // Clean up timers on unmount
      clearToolExecutionTimers();
    };
  }, [
    sessionId,
    handleAvatarEvent,
    stopMimic,
    toolExecutionState.isActive,
    startToolExecutionAnimation,
    endToolExecutionAnimation,
    clearToolExecutionTimers,
  ]);

  // Animation callbacks - called by VRMAvatar
  const onAnimationComplete = useCallback(
    (animation: AvatarAnimation) => {
      // One-time animations (greeting, wave, etc.) should return to idle
      const oneTimeAnimations = ['greeting', 'wave', 'nod', 'shake_head', 'celebrate'];
      if (oneTimeAnimations.includes(animation)) {
        setCurrentAnimation('idle');
      }
    },
    [setCurrentAnimation]
  );

  // Cleanup animation timeout on unmount
  useEffect(() => {
    return () => {
      if (animationTimeoutRef.current) {
        clearTimeout(animationTimeoutRef.current);
      }
    };
  }, []);

  return {
    currentEmotion,
    currentAnimation,
    speakingText,
    isSpeaking,
    lookTarget,
    customBlendShapes,
    sceneState,
    // Tool execution animation state
    toolExecutionState,
    // Current tool reason
    currentToolReason,
    // Mimic state
    mimicRequest,
    isMimicking,
    mimicFrameRef,
    playbackRecording,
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
    restoreSceneState,
    // Mimic controls
    updateMimicFrame,
    stopMimic,
    // Animation callbacks
    onAnimationComplete,
  };
}

export default useAvatarController;
