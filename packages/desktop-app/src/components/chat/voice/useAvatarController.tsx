import { useCallback, useEffect, useRef, useState } from 'react';

import { createToolPresentation } from '@aglit-ai/types';
import type { ToolExecutionRecord } from '@aglit-ai/types';
import type {
  AvatarActionEvent,
  AvatarAnimation,
  AvatarEmotion,
  AvatarMoveTarget,
  BackgroundConfig,
  ComputerToolCategory,
  LightingConfig,
  MaterialModification,
  MimicRequest,
  MotionFrame,
  MotionRecording,
  SceneState,
  SpawnedObject,
  ToolExecutionAnimationState,
  UseAvatarControllerResult,
} from '@aglit-ai/types';

import { resolveToolReason } from '../utils/toolReason';

export type {
  AvatarAnimation,
  AvatarEmotion,
  BackgroundConfig,
  LightingConfig,
  SpawnedObject,
  MaterialModification,
  MotionFrame,
  MotionRecording,
  MimicRequest,
  SceneState,
} from '@aglit-ai/types';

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
  if (lowerName.startsWith('p1_custom') || lowerName.startsWith('custom_')) return 'app';
  if (lowerName.startsWith('p1_terminal') || lowerName.includes('terminal')) return 'terminal';
  if (lowerName.startsWith('p1_browser') || lowerName.includes('browser')) return 'browser';
  if (lowerName.startsWith('p1_desktop') || lowerName.includes('desktop')) return 'desktop';
  if (lowerName.startsWith('p1_file') || lowerName.includes('file')) return 'app';
  if (lowerName.startsWith('p1_photos')) return 'app';
  if (lowerName.startsWith('p1_office') || lowerName.includes('app_')) return 'app';
  return null;
}

// Animation priorities - higher priority animations can interrupt lower ones
const ANIMATION_PRIORITY: Record<AvatarAnimation, number> = {
  greeting: 100, // Highest - entrance animation
  wave: 90,
  jump: 88,
  dance: 85,
  celebrate: 80,
  typing: 70, // Tool execution
  walking: 60,
  walk: 60,
  running: 60,
  thinking: 40,
  listening: 30,
  nod: 20,
  head_nod_yes: 20,
  shake_head: 20,
  shake_head_no: 20,
  arm_stretching: 15,
  neck_stretching: 15,
  idle: 10, // Lowest - default fallback
};

// Minimum duration before allowing animation change (ms)
const MIN_ANIMATION_DURATION = 800;

type PendingAnimationRequest = { name: AvatarAnimation; loop: boolean } | null;

export function useAvatarController(sessionId?: string): UseAvatarControllerResult {
  const [currentEmotion, setCurrentEmotion] = useState<AvatarEmotion>('neutral');
  // Start with 'idle' - wave/greeting is triggered by ${action:wave} marker in intro phrase
  const [currentAnimation, setCurrentAnimationInternal] = useState<AvatarAnimation>('idle');
  const [currentAnimationLoop, setCurrentAnimationLoop] = useState(false);
  const [speakingText, setSpeakingText] = useState<string | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [lookTarget, setLookTarget] = useState<{ x: number; y: number; z: number } | null>(null);
  const [customBlendShapes, setCustomBlendShapes] = useState<Record<string, number>>({});
  const [sceneState, setSceneState] = useState<SceneState>(DEFAULT_SCENE_STATE);
  const [moveTarget, setMoveTarget] = useState<AvatarMoveTarget | null>(null);

  // Tool execution animation state
  const [toolExecutionState, setToolExecutionState] = useState<ToolExecutionAnimationState>(
    DEFAULT_TOOL_EXECUTION_STATE
  );
  const toolExecutionTimersRef = useRef<NodeJS.Timeout[]>([]);

  // Current tool reason (from tool_start event) - shown in dialog and spoken
  // Persists until next content replaces it (game-style dialog)
  const [currentToolReason, setCurrentToolReason] = useState<string | null>(null);
  // Ref for accumulating text_delta content
  const currentToolReasonRef = useRef<string | null>(null);

  // Track if ANY tool is currently executing
  // This is separate from toolExecutionState which only tracks computer tools
  const [isAnyToolActive, setIsAnyToolActive] = useState(false);
  // Track last tool activity time for "linger" effect - allows tool reason to show briefly after completion
  const lastToolActivityRef = useRef<number>(0);

  // Mimic state - use ref for high-frequency updates (30fps)
  const [mimicRequest, setMimicRequest] = useState<MimicRequest | null>(null);
  const [isMimicking, setIsMimicking] = useState(false);
  const [playbackRecording, setPlaybackRecording] = useState<MotionRecording | null>(null);
  const mimicFrameRef = useRef<MotionFrame | null>(null);
  const playbackRafRef = useRef<number | null>(null);

  // Animation queue system - prevents rapid animation switching
  const animationStartTimeRef = useRef<number>(Date.now());
  const pendingAnimationRef = useRef<PendingAnimationRequest>(null);
  const animationTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const currentAnimationRef = useRef<AvatarAnimation>(currentAnimation);
  const currentAnimationLoopRef = useRef<boolean>(currentAnimationLoop);
  const idleStretchTimerRef = useRef<NodeJS.Timeout | null>(null);
  const isSpeakingRef = useRef(isSpeaking);
  const toolExecutionActiveRef = useRef(toolExecutionState.isActive);
  const isMimickingRef = useRef(isMimicking);

  // Keep ref in sync with state
  currentAnimationRef.current = currentAnimation;
  currentAnimationLoopRef.current = currentAnimationLoop;
  useEffect(() => {
    isSpeakingRef.current = isSpeaking;
    toolExecutionActiveRef.current = toolExecutionState.isActive;
    isMimickingRef.current = isMimicking;
  }, [isSpeaking, toolExecutionState.isActive, isMimicking]);

  // Queued animation setter that respects priorities and minimum duration
  const setCurrentAnimation = useCallback((newAnimation: AvatarAnimation, loop = false) => {
    const now = Date.now();
    const elapsed = now - animationStartTimeRef.current;
    const current = currentAnimationRef.current;
    const currentPriority = ANIMATION_PRIORITY[current] ?? 0;
    const newPriority = ANIMATION_PRIORITY[newAnimation] ?? 0;

    // Same animation - no change needed
    if (newAnimation === current) {
      pendingAnimationRef.current = null;
      // Still allow loop flag to be updated for the active animation.
      setCurrentAnimationLoop(loop);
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
      setCurrentAnimationLoop(loop);
      setCurrentAnimationInternal(newAnimation);
      return;
    }

    // If minimum duration hasn't passed, queue the animation
    if (elapsed < MIN_ANIMATION_DURATION) {
      pendingAnimationRef.current = { name: newAnimation, loop };

      // Set timeout to apply pending animation after minimum duration
      if (!animationTimeoutRef.current) {
        const remaining = MIN_ANIMATION_DURATION - elapsed;
        animationTimeoutRef.current = setTimeout(() => {
          animationTimeoutRef.current = null;
          const pending = pendingAnimationRef.current;
          const pendingName = pending?.name;
          const pendingLoop = pending?.loop ?? false;
          if (pendingName && pendingName !== currentAnimationRef.current) {
            pendingAnimationRef.current = null;
            animationStartTimeRef.current = Date.now();
            setCurrentAnimationLoop(pendingLoop);
            setCurrentAnimationInternal(pendingName);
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
    setCurrentAnimationLoop(loop);
    setCurrentAnimationInternal(newAnimation);
  }, []); // No dependencies - uses refs for current values

  const scheduleIdleStretch = useCallback(() => {
    if (idleStretchTimerRef.current) return;
    const delayMs = 12000 + Math.random() * 18000;
    idleStretchTimerRef.current = setTimeout(() => {
      idleStretchTimerRef.current = null;
      if (
        currentAnimationRef.current !== 'idle' ||
        isSpeakingRef.current ||
        toolExecutionActiveRef.current ||
        isMimickingRef.current
      ) {
        return;
      }

      const stretch: AvatarAnimation = Math.random() < 0.5 ? 'arm_stretching' : 'neck_stretching';
      setCurrentAnimation(stretch);
    }, delayMs);
  }, [setCurrentAnimation]);

  useEffect(() => {
    if (
      currentAnimation === 'idle' &&
      !isSpeaking &&
      !toolExecutionState.isActive &&
      !isMimicking
    ) {
      scheduleIdleStretch();
      return;
    }

    if (idleStretchTimerRef.current) {
      clearTimeout(idleStretchTimerRef.current);
      idleStretchTimerRef.current = null;
    }
  }, [currentAnimation, isSpeaking, toolExecutionState.isActive, isMimicking, scheduleIdleStretch]);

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

  // Playback loop for saved motion recordings. This drives the avatar via mimicFrameRef
  // without re-rendering at 30fps.
  useEffect(() => {
    const recording = playbackRecording;
    if (!recording) return;

    const frames = Array.isArray(recording.frames) ? recording.frames : [];
    const fps = typeof recording.fps === 'number' && recording.fps > 0 ? recording.fps : 30;
    const frameDurationMs = 1000 / fps;

    if (frames.length === 0) {
      stopMimic();
      return;
    }

    // If live mimic capture is active, stop capture before playing back.
    setMimicRequest(null);
    setIsMimicking(true);

    let lastIndex = -1;
    const startTime = performance.now();

    const tick = (now: number) => {
      const elapsedMs = now - startTime;
      const index = Math.min(frames.length - 1, Math.floor(elapsedMs / frameDurationMs));

      if (index !== lastIndex) {
        mimicFrameRef.current = frames[index] ?? null;
        lastIndex = index;
      }

      if (index >= frames.length - 1) {
        playbackRafRef.current = null;
        stopMimic();
        return;
      }

      playbackRafRef.current = window.requestAnimationFrame(tick);
    };

    playbackRafRef.current = window.requestAnimationFrame(tick);

    return () => {
      if (playbackRafRef.current !== null) {
        window.cancelAnimationFrame(playbackRafRef.current);
        playbackRafRef.current = null;
      }
    };
  }, [playbackRecording, stopMimic]);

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
      const payload =
        event.payload ??
        (event as unknown as {
          action?: AvatarActionEvent['payload']['action'];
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
        });
      if (!payload?.action) {
        console.warn('[useAvatarController] Ignoring avatar_action without payload', event);
        return;
      }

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
      } = payload;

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

        case 'speak_text':
          // Early text update - shows text immediately before TTS generation completes
          if (text) {
            setSpeakingText(text);
          }
          break;

        case 'look_at':
          if (target) {
            setLookTarget(target);
          }
          break;

        case 'walk_to':
          if (target) {
            // Inline move request here to avoid referencing requestMoveTo before it is declared.
            setMoveTarget(target);
            setCurrentAnimation('walking', true);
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
    setCurrentAnimation(animation, false);
  }, []);

  const setAnimationWithLoop = useCallback((animation: AvatarAnimation, loop: boolean) => {
    setCurrentAnimation(animation, loop);
  }, []);

  const requestMoveTo = useCallback(
    (target: AvatarMoveTarget) => {
      setMoveTarget(target);
      // Walking is a looping locomotion animation; we end it when VRMAvatar reports arrival.
      setCurrentAnimation('walking', true);
    },
    [setCurrentAnimation]
  );

  const clearMoveTarget = useCallback(() => {
    setMoveTarget(null);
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
          const toolName = detail.data?.toolName || detail.data?.name || '';
          const args = detail.data?.arguments || {};
          const metadata =
            detail.data?.metadata && typeof detail.data.metadata === 'object'
              ? (detail.data.metadata as Record<string, unknown>)
              : null;
          const hiddenFromConversation =
            metadata?.hiddenFromConversation === true ||
            metadata?.hidden_from_conversation === true;
          if (hiddenFromConversation) {
            break;
          }

          // Mark that a tool is executing
          setIsAnyToolActive(true);
          lastToolActivityRef.current = Date.now();
          // Reset accumulated text (tool reason will replace it)
          currentToolReasonRef.current = '';
          // Clear stale speaking text so currentToolReason can display in the
          // dialog priority chain. For speech tools (avatar speak), the
          // speak_text event that follows will re-set speakingText immediately.
          setSpeakingText(null);

          // Check if this is a computer-related tool
          console.log('[useAvatarController] tool_start received:', {
            toolName,
            arguments: detail.data?.arguments,
            displayName: detail.data?.displayName,
            x_aglit_ai_tool_reason:
              detail.data?.arguments?.x_aglit_ai_tool_reason || detail.data?.x_aglit_ai_tool_reason,
          });
          const category = getComputerToolCategory(toolName);
          if (category && !toolExecutionState.isActive) {
            startToolExecutionAnimation(category);
          }
          // Extract tool reason - prefer explicit reason, fall back to displayName or generated
          // For speech tools, show the actual spoken content instead of tool_reason
          // This ensures the chatbox shows what's actually spoken
          let reason: string | undefined;
          if (toolName === 'p1_system') {
            const systemArgs = args as { action?: string; finalMessage?: unknown };
            if (
              systemArgs.action === 'respond_to_user' &&
              typeof systemArgs.finalMessage === 'string'
            ) {
              reason = systemArgs.finalMessage;
            }
          } else if (toolName === 'p1_avatar') {
            const avatarArgs = args as { action?: string; text?: unknown };
            if (avatarArgs.action === 'speak' && typeof avatarArgs.text === 'string') {
              reason = avatarArgs.text;
            }
          }
          // Fall back to tool_reason for other tools
          if (!reason) {
            const toolMetadata =
              detail.data?.metadata && typeof detail.data.metadata === 'object'
                ? (detail.data.metadata as Record<string, unknown>)
                : undefined;
            const toolExecution = {
              id:
                typeof detail.data?.id === 'string' && detail.data.id.trim().length > 0
                  ? detail.data.id
                  : `avatar-tool-${Date.now()}`,
              toolName,
              presentation: createToolPresentation({
                toolName,
                resolvedToolId:
                  typeof toolMetadata?.resolvedToolId === 'string'
                    ? toolMetadata.resolvedToolId
                    : toolName,
                displayName:
                  typeof detail.data?.displayName === 'string'
                    ? detail.data.displayName
                    : toolName,
                actionLabel:
                  typeof toolMetadata?.actionLabel === 'string'
                    ? toolMetadata.actionLabel
                    : undefined,
                appIcon:
                  typeof toolMetadata?.appIcon === 'string' ? toolMetadata.appIcon : undefined,
                appId: typeof toolMetadata?.appId === 'string' ? toolMetadata.appId : undefined,
              }),
              arguments: args,
              metadata: toolMetadata,
              result: detail.data?.result,
              isError: false,
              timestamp: new Date(),
              filePath: '',
            } as ToolExecutionRecord;
            reason =
              resolveToolReason(toolExecution) ||
              args.x_aglit_ai_tool_reason ||
              detail.data?.x_aglit_ai_tool_reason;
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
              const rawCommand = typeof args.command === 'string' ? args.command.trim() : '';
              const rawText = typeof args.text === 'string' ? args.text.trim() : '';
              const command = rawCommand || rawText;
              if (command) {
                const firstLine = command.split('\n')[0]?.trim();
                const clipped =
                  firstLine && firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
                reason = clipped ? `Run ${clipped}...` : 'Running a command...';
              } else {
                reason = 'Running a command...';
              }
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
          // Mark that tool execution finished
          setIsAnyToolActive(false);
          lastToolActivityRef.current = Date.now();

          // End animation if we were in tool execution mode
          if (toolExecutionState.isActive) {
            endToolExecutionAnimation();
          }
          // Don't clear tool reason - let it persist until next content replaces it
          // (game-style dialog that stays until overridden)
          break;
        }

        case 'message_start': {
          // New message starting - reset accumulated text
          currentToolReasonRef.current = '';
          break;
        }

        case 'text_delta': {
          // Model is outputting text (reasoning/thinking) - show it in the dialog
          // This shows what the model is thinking before it calls tools
          // text_delta events use 'delta' property for the text content
          const delta = detail.delta;
          if (delta && typeof delta === 'string' && delta.trim()) {
            // Accumulate text deltas since they come in chunks
            const currentText = currentToolReasonRef.current || '';
            const newText = currentText + delta;
            currentToolReasonRef.current = newText;
            console.log(
              '[useAvatarController] text_delta received:',
              delta.slice(0, 50),
              'total:',
              newText.length
            );
            setCurrentToolReason(newText.trim());
          }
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
      const oneTimeAnimations = [
        'greeting',
        'wave',
        'nod',
        'head_nod_yes',
        'shake_head',
        'shake_head_no',
        'celebrate',
        'arm_stretching',
        'neck_stretching',
      ];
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
      if (idleStretchTimerRef.current) {
        clearTimeout(idleStretchTimerRef.current);
      }
    };
  }, []);

  return {
    currentEmotion,
    currentAnimation,
    currentAnimationLoop,
    speakingText,
    isSpeaking,
    lookTarget,
    customBlendShapes,
    sceneState,
    moveTarget,
    // Tool execution animation state
    toolExecutionState,
    // Current tool reason
    currentToolReason,
    // Whether any tool is currently executing
    isAnyToolActive,
    // Last tool activity timestamp (for linger effect)
    lastToolActivity: lastToolActivityRef.current,
    // Mimic state
    mimicRequest,
    isMimicking,
    mimicFrameRef,
    playbackRecording,
    handleAvatarEvent,
    setEmotion,
    setAnimation,
    setAnimationWithLoop,
    speak,
    stopSpeaking,
    setBackground,
    setLighting,
    spawnObject,
    removeObject,
    modifyMaterial,
    applySceneState,
    restoreSceneState,
    requestMoveTo,
    clearMoveTarget,
    // Mimic controls
    updateMimicFrame,
    stopMimic,
    // Animation callbacks
    onAnimationComplete,
  };
}

export default useAvatarController;
