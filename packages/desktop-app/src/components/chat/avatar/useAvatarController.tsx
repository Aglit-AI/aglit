import { useCallback, useEffect, useState } from 'react';

type AvatarAction = 'emotion' | 'animation' | 'speak' | 'look_at' | 'custom';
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
  };
  timestamp: number;
}

interface UseAvatarControllerResult {
  currentEmotion: AvatarEmotion;
  currentAnimation: AvatarAnimation;
  speakingText: string | null;
  isSpeaking: boolean;
  lookTarget: { x: number; y: number; z: number } | null;
  customBlendShapes: Record<string, number>;
  handleAvatarEvent: (event: AvatarActionEvent) => void;
  setEmotion: (emotion: AvatarEmotion) => void;
  setAnimation: (animation: AvatarAnimation) => void;
  speak: (text: string) => void;
  stopSpeaking: () => void;
}

export function useAvatarController(sessionId: string): UseAvatarControllerResult {
  const [currentEmotion, setCurrentEmotion] = useState<AvatarEmotion>('neutral');
  const [currentAnimation, setCurrentAnimation] = useState<AvatarAnimation>('idle');
  const [speakingText, setSpeakingText] = useState<string | null>(null);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [lookTarget, setLookTarget] = useState<{ x: number; y: number; z: number } | null>(null);
  const [customBlendShapes, setCustomBlendShapes] = useState<Record<string, number>>({});

  // Handle incoming avatar action events from the tool
  const handleAvatarEvent = useCallback((event: AvatarActionEvent) => {
    const { action, emotion, animation, text, target, blend_shapes, duration } = event.payload;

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
    }
  }, []);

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
    handleAvatarEvent,
    setEmotion,
    setAnimation,
    speak,
    stopSpeaking,
  };
}

export default useAvatarController;
