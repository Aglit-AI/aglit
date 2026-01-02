import type { SpeakerSegment } from '@/hooks/useAudioRecorder';
import { executeTool } from '@/hooks/useToolsAPI';
import { useTypedTranslation } from '@/i18n';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';
import { getAssetPath } from '@/utils/assets';

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream, SessionPausedAction } from '@aglit-ai/types';
import {
  AVATAR_MODELS,
  DEFAULT_NEW_AGENT_AVATAR_ID,
  ROOT_AGENT_AVATAR_ID,
  getAvatarModel,
} from '@aglit-ai/types';
import { ChevronLeft, ChevronRight } from 'lucide-react';

import { stripPhonemeSyntax } from '../utils/ttsTextUtils';
import { AvatarScene } from './AvatarScene';
// import { ThoughtBubble } from './ThoughtBubble'; // Temporarily disabled
import { type AvatarAnimation, useAvatarController } from './useAvatarController';

// Module-level tracking for intro phrases to persist across HMR and component remounts
// Key format: `${agentId}:${sessionId || 'pending'}` - tracks if intro was queued for this agent/session
const introQueuedForSession = new Map<string, boolean>();

function trackIntroQueued(agentId: string, sessionId: string | null): void {
  const key = `${agentId}:${sessionId || 'pending'}`;
  introQueuedForSession.set(key, true);
}

function wasIntroQueued(agentId: string, sessionId: string | null): boolean {
  const key = `${agentId}:${sessionId || 'pending'}`;
  // Also check pending key when we have a real sessionId (lazy session upgrade)
  const pendingKey = `${agentId}:pending`;
  return (
    introQueuedForSession.has(key) || (sessionId !== null && introQueuedForSession.has(pendingKey))
  );
}

// Speaker colors for different speakers in diarization
const SPEAKER_COLORS = [
  { bg: 'bg-blue-500/20', text: 'text-blue-400', border: 'border-blue-500/30' },
  { bg: 'bg-green-500/20', text: 'text-green-400', border: 'border-green-500/30' },
  { bg: 'bg-purple-500/20', text: 'text-purple-400', border: 'border-purple-500/30' },
  { bg: 'bg-amber-500/20', text: 'text-amber-400', border: 'border-amber-500/30' },
  { bg: 'bg-pink-500/20', text: 'text-pink-400', border: 'border-pink-500/30' },
  { bg: 'bg-cyan-500/20', text: 'text-cyan-400', border: 'border-cyan-500/30' },
];

/** Get a consistent color for a speaker ID */
function getSpeakerColor(speakerId: string): (typeof SPEAKER_COLORS)[0] {
  // Extract number from "SPEAKER_00" format
  const match = speakerId.match(/(\d+)$/);
  const index = match ? parseInt(match[1], 10) : 0;
  return SPEAKER_COLORS[index % SPEAKER_COLORS.length];
}

/** Format speaker label for display */
function formatSpeakerLabel(speakerId: string): string {
  // Convert "SPEAKER_00" to "User 1"
  const match = speakerId.match(/(\d+)$/);
  if (match) {
    return `User ${parseInt(match[1], 10) + 1}`;
  }
  return speakerId;
}

/** Check if there are multiple unique speakers */
function hasMultipleSpeakers(segments: SpeakerSegment[]): boolean {
  if (segments.length === 0) return false;
  const uniqueSpeakers = new Set(segments.map(s => s.speaker));
  return uniqueSpeakers.size > 1;
}

/** Speech priority scores - higher = speak first */
type SpeechPriority = 'intro' | 'ack' | 'tool' | 'thought';

function getPriorityScore(priority: SpeechPriority): number {
  switch (priority) {
    case 'intro':
      return 100; // Introduction phrases
    case 'ack':
      return 90; // Quick acknowledgments ("On it!", "Got it!")
    case 'tool':
      return 50; // Tool reason announcements
    case 'thought':
      return 10; // LLM streaming text (lowest)
    default:
      return 0;
  }
}

/** User message item for the message queue */
export type UserMessageItem = { id: string; text: string; timestamp: number; fading: boolean };

/** Message display and fade duration constants */
export const MESSAGE_DISPLAY_MS = 5000; // Show for 5 seconds
export const MESSAGE_FADE_MS = 1000; // Fade out over 1 second

type AvatarPhase = 'entering' | 'listening' | 'thinking' | 'speaking' | 'idle';

/** Animation marker from TTS response - synced with speech */
interface TTSAnimation {
  name: string;
  time: number;
  loop?: boolean;
  duration?: number;
}

interface AvatarModeContainerProps {
  sessionId: string | null; // null when session not yet created (lazy session)
  streamingText?: string;
  onExitAvatarMode?: () => void;
  /** Audio level for lip sync (switches between TTS and mic based on playback state) */
  audioLevel?: number;
  /** Microphone audio level specifically (for barge-in detection during TTS) */
  micAudioLevel?: number;
  isRecording?: boolean;
  isProcessing?: boolean;
  /** Whether TTS audio is currently playing (for lip sync) */
  isTTSPlaying?: boolean;
  /** Phoneme schedule for lip sync (from TTS) */
  phonemeSchedule?: Array<{ phoneme: string; start: number; end: number }>;
  /** Audio start time for phoneme sync (from useVoicePlayback) */
  audioStartTime?: number | null;
  /** Whether the LLM is processing a request (text submitted, waiting for response) */
  isLoading?: boolean;
  liveStreams?: LiveStream[];
  onStreamClick?: (streamId: string) => void;
  /** User's voice transcription (what they said) */
  voiceTranscription?: string | null;
  /** Last user message sent via chat (shown briefly like transcription) */
  lastUserMessage?: string | null;
  /** Speaker segments from diarization */
  speakerSegments?: SpeakerSegment[];
  /** Assistant's LLM response */
  voiceAssistantResponse?: string | null;
  /** Voice error message */
  voiceError?: string | null;
  /** Agent name to display in dialog frame */
  agentName?: string;
  /** Suggested follow-up actions */
  suggestedFollowUps?: string[];
  /** Agent-specific avatar model ID (overrides global setting) */
  avatarModelOverride?: string | null;
  /** Agent-specific avatar scene ID (overrides global setting) */
  avatarSceneOverride?: string | null;
  /** Callback when a suggestion is clicked */
  onSuggestionSelect?: (value: string) => void;
  /** Pending tool approval for avatar mode controls */
  pendingToolApproval?: SessionPausedAction | null;
  /** Whether agent mode (approve all) is enabled */
  isAgentModeEnabled?: boolean;
  /** Approval action loading state */
  isApproving?: boolean;
  isRejecting?: boolean;
  /** Approval action callbacks */
  onApprovePendingTool?: () => void;
  onRejectPendingTool?: () => void;
  onApproveAllTools?: () => void;
  onViewApprovalDetails?: () => void;
  /** Called when avatar finishes entering and is ready for intro */
  onIntroReady?: () => void;
  /** Introduction phrases for the agent */
  introductionPhrases?: string[];
  /** Whether the session has existing messages (skip intro if true) */
  hasExistingMessages?: boolean;
  /** Agent ID for tool execution */
  agentId?: string;
  /** Callback to play TTS audio */
  onPlayTTS?: (audioPath: string) => Promise<void>;
  /** Callback to stop TTS playback (for barge-in support) */
  onStopTTS?: () => void;
  /** Disable speech queue (when voice server loop handles TTS via websocket) */
  disableSpeechQueue?: boolean;
  /** Compact mode for windowed overlay - removes min-height constraint */
  compact?: boolean;
  /** Initial scene state to restore when opening a saved session */
  initialSceneState?: {
    background?: { type: 'color' | 'image'; color?: string; imageUrl?: string } | null;
    lighting?: {
      ambient?: { color?: string; intensity?: number };
      directional?: {
        color?: string;
        intensity?: number;
        position?: { x: number; y: number; z: number };
      };
    } | null;
    spawnedObjects?: Array<{
      id: string;
      type: 'box' | 'sphere' | 'cylinder' | 'plane' | 'model';
      modelUrl?: string;
      position?: { x: number; y: number; z: number };
      scale?: { x: number; y: number; z: number };
      rotation?: { x: number; y: number; z: number };
      color?: string;
      texture?: string;
    }>;
  } | null;
}

export const AvatarModeContainer = memo(function AvatarModeContainer({
  sessionId,
  streamingText,
  onExitAvatarMode: _onExitAvatarMode,
  audioLevel = 0,
  micAudioLevel = 0,
  isRecording = false,
  isProcessing = false,
  isTTSPlaying = false,
  phonemeSchedule,
  audioStartTime,
  isLoading = false,
  liveStreams: _liveStreams = [],
  onStreamClick: _onStreamClick,
  voiceTranscription,
  lastUserMessage,
  speakerSegments = [],
  voiceAssistantResponse,
  voiceError,
  agentName = 'Assistant',
  suggestedFollowUps = [],
  onSuggestionSelect,
  pendingToolApproval,
  isAgentModeEnabled: _isAgentModeEnabled = false,
  isApproving = false,
  isRejecting = false,
  onApprovePendingTool,
  onRejectPendingTool,
  onApproveAllTools,
  onViewApprovalDetails,
  onIntroReady,
  introductionPhrases = [],
  hasExistingMessages = false,
  agentId,
  onPlayTTS,
  onStopTTS,
  disableSpeechQueue = false,
  compact = false,
  initialSceneState,
  avatarModelOverride,
  avatarSceneOverride,
}: AvatarModeContainerProps) {
  // Translation hook - unused now but keeping import for future i18n
  void useTypedTranslation;
  const containerRef = useRef<HTMLDivElement>(null);
  const dialogScrollRef = useRef<HTMLDivElement>(null);
  const globalAvatarScene = useProviderSettingsStore(state => state.avatarScene);
  // Use agent-specific avatar if provided, otherwise use agent-appropriate default
  // Root agent gets 'aglit' avatar, other agents get 'vroid-sample-a'
  const avatarModel =
    avatarModelOverride ??
    (agentId === 'root-agent' ? ROOT_AGENT_AVATAR_ID : DEFAULT_NEW_AGENT_AVATAR_ID);
  const avatarScene = avatarSceneOverride ?? globalAvatarScene;
  const [isLoaded, setIsLoaded] = useState(false);
  const [loadingProgress, setLoadingProgress] = useState(0);
  const [phase, setPhase] = useState<AvatarPhase>('entering');
  const [choicePage, setChoicePage] = useState(0);
  const CHOICES_PER_PAGE = 3;

  // Debug: Log props on mount and key changes
  useEffect(() => {
    console.log(
      `🎯 [AvatarMode] Props: streamingText=${streamingText?.length ?? 0} chars, voiceTranscription=${voiceTranscription ?? 'null'}, agentId=${agentId}`
    );
  }, [streamingText, voiceTranscription, agentId]);

  // =========== USER MESSAGE QUEUE ===========
  // Queue of user messages that fade away after a delay
  const [userMessageQueue, setUserMessageQueue] = useState<UserMessageItem[]>([]);

  // =========== UNIFIED SPEECH QUEUE ===========
  // Single queue for all speech sources: intro, tool reason, LLM thoughts
  // Replaces the 3 independent TTS effects that caused race conditions
  type SpeechItem = { text: string; priority: SpeechPriority; id: string };
  const [speechQueue, setSpeechQueue] = useState<SpeechItem[]>([]);
  const isProcessingSpeechRef = useRef(false);
  // Track if we're currently playing intro TTS (for greeting animation)
  const [isPlayingIntro, setIsPlayingIntro] = useState(false);
  // Current/last spoken text for dialog display
  const [dialogText, setDialogText] = useState<string | null>(null);

  const {
    currentEmotion,
    currentAnimation,
    speakingText: _speakingText,
    isSpeaking,
    sceneState,
    toolExecutionState,
    currentToolReason,
    setAnimation,
    setEmotion,
    restoreSceneState,
    onAnimationComplete: baseOnAnimationComplete,
  } = useAvatarController(sessionId ?? undefined);

  // Wrap onAnimationComplete to pass through to base handler
  const wrappedOnAnimationComplete = useCallback(
    (animation: string) => {
      baseOnAnimationComplete(animation as any);
    },
    [baseOnAnimationComplete]
  );

  // =========== QUEUE SPEECH CALLBACK ===========
  // Add text to speech queue - skips empty strings
  const queueSpeech = useCallback((text: string, priority: SpeechPriority) => {
    const trimmed = text?.trim();
    if (!trimmed) return;
    setSpeechQueue(prev => [...prev, { text: trimmed, priority, id: crypto.randomUUID() }]);
  }, []);

  // =========== SPEECH QUEUE PROCESSOR ===========
  // Use ref for onPlayTTS to avoid effect re-triggering when callback changes identity
  const onPlayTTSRef = useRef(onPlayTTS);
  useEffect(() => {
    onPlayTTSRef.current = onPlayTTS;
  }, [onPlayTTS]);

  // Single effect that processes the queue sequentially with priority ordering
  useEffect(() => {
    const playTTS = onPlayTTSRef.current;
    console.log(
      `[SpeechQueue] Check: queue=${speechQueue.length} processing=${isProcessingSpeechRef.current} agentId=${!!agentId} playTTS=${!!playTTS}`
    );

    if (speechQueue.length === 0) return;
    if (isProcessingSpeechRef.current) return;
    if (!agentId || !playTTS) {
      console.log('[SpeechQueue] Waiting for:', !agentId ? 'agentId' : 'playTTS');
      return;
    }

    isProcessingSpeechRef.current = true;

    // Pick highest priority item (not FIFO!)
    const current = speechQueue.reduce((highest, item) =>
      getPriorityScore(item.priority) > getPriorityScore(highest.priority) ? item : highest
    );

    console.log('[SpeechQueue] Processing:', current.priority, '-', current.text.slice(0, 30));

    // Track intro playback for greeting animation
    if (current.priority === 'intro') {
      setIsPlayingIntro(true);
    }

    // Update dialog to show what's being spoken
    setDialogText(current.text);

    void (async () => {
      try {
        const result = await executeTool({
          toolName: 'p1_avatar',
          args: {
            action: 'speak',
            text: current.text,
            use_cached: current.priority === 'intro' || current.priority === 'ack',
          },
          x_aglit_tool_reason: `UI: Speak ${current.priority}`,
          agentId,
          sessionId: sessionId ?? undefined,
        });

        if (result.success) {
          const data = result.data as
            | {
                audioPath?: string;
                streamed?: boolean;
                animations?: TTSAnimation[];
                text?: string; // Processed text with variables substituted
              }
            | undefined;
          const audioPath = data?.audioPath;

          // Update dialog with processed text (variables substituted)
          if (data?.text) {
            setDialogText(data.text);
          }

          // Schedule animations from TTS markers (e.g., {action:wave}, {action:nod:loop})
          if (data?.animations && data.animations.length > 0) {
            console.log('[SpeechQueue] Scheduling animations:', data.animations);
            const animTimers: NodeJS.Timeout[] = [];
            for (const anim of data.animations) {
              const timer = setTimeout(() => {
                console.log(`[SpeechQueue] Triggering animation: ${anim.name}`);
                setAnimation(anim.name as AvatarAnimation);
                // If animation has a specific duration, return to idle after
                if (anim.duration && !anim.loop) {
                  setTimeout(() => setAnimation('idle'), anim.duration * 1000);
                }
              }, anim.time * 1000);
              animTimers.push(timer);
            }
            // Clean up timers on unmount (timers are short-lived so this is mainly for safety)
            return () => animTimers.forEach(t => clearTimeout(t));
          }

          // Skip if already streamed via WebSocket (audioPath will be 'streamed')
          if (audioPath && audioPath !== 'streamed' && !data?.streamed) {
            console.log('[SpeechQueue] Playing audio from file');
            await onPlayTTSRef.current?.(audioPath);
          } else if (data?.streamed) {
            console.log('[SpeechQueue] Audio already played via WebSocket');
          }
        } else {
          console.error('[SpeechQueue] TTS failed:', result.error);
        }
      } catch (err) {
        console.error('[AvatarModeContainer] Speech error:', err);
      } finally {
        // Note: Don't clear isPlayingIntro here - it gets cleared when TTS playback
        // actually finishes (tracked by isTTSPlaying going false)
        // Remove the processed item by ID (not index, since we picked by priority)
        setSpeechQueue(prev => prev.filter(item => item.id !== current.id));
        isProcessingSpeechRef.current = false;
      }
    })();
  }, [speechQueue, agentId, sessionId]);

  // Clear isPlayingIntro and dialogText when TTS playback actually finishes
  // This is separate from the speech queue processor because onPlayTTS returns
  // after queuing audio, not after playback completes
  const wasTTSPlayingRef = useRef(false);
  useEffect(() => {
    if (isTTSPlaying) {
      wasTTSPlayingRef.current = true;
    } else if (wasTTSPlayingRef.current) {
      // TTS just finished playing
      if (isPlayingIntro) {
        setIsPlayingIntro(false);
      }
      wasTTSPlayingRef.current = false;
      // Clear dialogText when speech finishes AND queue is empty
      // This allows currentToolReason to show in the fallback chain
      if (speechQueue.length === 0) {
        setDialogText(null);
      }
    }
  }, [isTTSPlaying, isPlayingIntro, speechQueue.length]);

  // Restore persisted scene state when opening a saved session
  const hasRestoredSceneRef = useRef<string | null>(null);
  useEffect(() => {
    // Reset restoration flag when sessionId changes
    if (sessionId !== hasRestoredSceneRef.current) {
      hasRestoredSceneRef.current = null;
    }
  }, [sessionId]);

  useEffect(() => {
    if (initialSceneState && hasRestoredSceneRef.current !== sessionId) {
      restoreSceneState({
        background: initialSceneState.background ?? null,
        lighting: initialSceneState.lighting ?? null,
        spawnedObjects: initialSceneState.spawnedObjects ?? [],
        materialModifications: [],
      });
      hasRestoredSceneRef.current = sessionId;
    }
  }, [initialSceneState, restoreSceneState, sessionId]);

  const trimmedFollowUps = useMemo(
    () =>
      suggestedFollowUps
        .map(phrase => (typeof phrase === 'string' ? phrase.trim() : ''))
        .filter(Boolean),
    [suggestedFollowUps]
  );
  // Hide suggestions when user has sent a message (voice or text)
  const hasUserMessage = userMessageQueue.length > 0 || isProcessing || isLoading;

  const showFollowUpList =
    trimmedFollowUps.length > 0 && isLoaded && phase !== 'entering' && !hasUserMessage;

  const showApprovalActions = Boolean(
    pendingToolApproval && pendingToolApproval.status === 'pending'
  );

  // Track previous approval status to detect transitions
  const prevApprovalStatusRef = useRef<string | null>(null);
  // Flag to briefly suppress fallback content after approval clears
  const [approvalJustCleared, setApprovalJustCleared] = useState(false);

  // Clear dialogText and speech queue when approval completes (prevents flash of old content)
  useEffect(() => {
    const currentStatus = pendingToolApproval?.status ?? null;
    const prevStatus = prevApprovalStatusRef.current;

    // If status changed from 'pending' to something else (approved/rejected/null)
    if (prevStatus === 'pending' && currentStatus !== 'pending') {
      setDialogText(null);
      setSpeechQueue([]);
      setApprovalJustCleared(true);
      // Clear the flag after a short delay to allow new content to arrive
      const timeout = setTimeout(() => setApprovalJustCleared(false), 500);
      prevApprovalStatusRef.current = currentStatus;
      return () => clearTimeout(timeout);
    }

    prevApprovalStatusRef.current = currentStatus;
  }, [pendingToolApproval?.status]);

  // Thought bubble just shows "Thinking..." while waiting for LLM
  // const thoughtBubbleText = null; // Temporarily disabled

  // Extract approval text for display (if pending)
  const approvalDialogText = useMemo(() => {
    if (!showApprovalActions || !pendingToolApproval) return null;
    const reason = pendingToolApproval.tool?.arguments?.x_aglit_tool_reason;
    if (reason && typeof reason === 'string') return reason;
    if (pendingToolApproval.message) return pendingToolApproval.message;
    const toolName = pendingToolApproval.tool?.displayName || pendingToolApproval.tool?.name;
    if (toolName) return `Requesting to use: ${toolName}`;
    return 'Tool approval pending.';
  }, [showApprovalActions, pendingToolApproval]);

  // Dialog displays: approval text, queue dialog text, tool reason, voice response, streaming text, or empty
  // Use multiple fallbacks to ensure dialog shows something when content is available
  // Strip phoneme syntax (e.g., [Aglit](/ˈæɡlɪt/)) for clean display
  const rawDialogText =
    approvalDialogText ||
    dialogText ||
    currentToolReason ||
    voiceAssistantResponse ||
    streamingText ||
    '';
  const displayDialogText = stripPhonemeSyntax(rawDialogText);

  // Preserve last displayed text to avoid flash of empty content during transitions
  // (e.g., when streamingText clears but TTS queue hasn't processed yet)
  // The dialog should persist until a NEW user message arrives, not just until TTS finishes
  const lastDisplayedTextRef = useRef<string>('');
  if (displayDialogText && !approvalJustCleared) {
    lastDisplayedTextRef.current = displayDialogText;
  }
  // Clear the ref when approval just cleared to prevent showing old content
  if (approvalJustCleared) {
    lastDisplayedTextRef.current = '';
  }
  // Clear the ref when a new user message arrives (new conversation turn)
  // This allows the dialog to show a clean state while waiting for the new response
  const hasNewUserMessage = isProcessing || isLoading || userMessageQueue.length > 0;
  const prevHasNewUserMessageRef = useRef(false);
  if (hasNewUserMessage && !prevHasNewUserMessageRef.current) {
    // New user message just arrived - clear the last displayed text
    // so we don't show stale content while processing
    lastDisplayedTextRef.current = '';
  }
  prevHasNewUserMessageRef.current = hasNewUserMessage;

  // Use current text if available, otherwise fall back to last displayed text
  // Keep showing last text until a new conversation turn begins (user sends message)
  // Skip fallback if approval just cleared (prevents flash of old intro text)
  const effectiveDialogText =
    displayDialogText ||
    (!approvalJustCleared && !hasNewUserMessage ? lastDisplayedTextRef.current : '');

  const shouldRenderDialog = Boolean(effectiveDialogText || showApprovalActions);

  // Auto-scroll dialog when content changes
  useEffect(() => {
    if (dialogScrollRef.current) {
      dialogScrollRef.current.scrollTop = dialogScrollRef.current.scrollHeight;
    }
  }, [effectiveDialogText]);

  // Effective speaking state - either from avatar controller or TTS playback
  const effectivelySpeaking = isSpeaking || isTTSPlaying;

  // Log when speaking state changes
  const prevEffectivelySpeakingRef = useRef(effectivelySpeaking);
  useEffect(() => {
    if (prevEffectivelySpeakingRef.current !== effectivelySpeaking) {
      console.log('[AvatarMode] effectivelySpeaking:', effectivelySpeaking, {
        isSpeaking,
        isTTSPlaying,
      });
      prevEffectivelySpeakingRef.current = effectivelySpeaking;
    }
  }, [effectivelySpeaking, isSpeaking, isTTSPlaying]);

  // Handle phase transitions based on state
  // Skip animation changes when tool execution animation is active (handled by useAvatarController)
  // Also skip during 'entering' phase to let entrance animation complete
  // NOTE: Using a ref to track phase to avoid effect re-triggering when we call setPhase
  const phaseRef = useRef(phase);
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  useEffect(() => {
    if (!isLoaded) return;

    // Don't override during entrance animation - let it complete first
    if (phaseRef.current === 'entering') return;

    // Don't override animations when tool execution animation is active
    if (toolExecutionState.isActive) return;

    // NOTE: Wave animation is triggered by {action:wave} marker in the intro phrase,
    // via the TTS animation timeline. No hardcoded greeting animation here.

    // Check if streamingText is actual content (not JSON system messages)
    const hasRealStreamingText =
      streamingText &&
      !streamingText.trim().startsWith('{') &&
      !streamingText.trim().startsWith('[');

    if (effectivelySpeaking) {
      if (phaseRef.current !== 'speaking') {
        setPhase('speaking');
      }
      if (currentAnimation !== 'idle') {
        setAnimation('idle');
      }
    } else if (isLoading || isProcessing || hasRealStreamingText) {
      if (phaseRef.current !== 'thinking') {
        setPhase('thinking');
      }
      if (currentAnimation !== 'thinking') {
        setAnimation('thinking');
        setEmotion('thinking');
      }
    } else if (isRecording) {
      if (phaseRef.current !== 'listening') {
        setPhase('listening');
      }
      if (currentAnimation !== 'listening') {
        setAnimation('listening');
        setEmotion('neutral');
      }
    } else {
      if (phaseRef.current !== 'idle') {
        setPhase('idle');
      }
      if (currentAnimation !== 'idle') {
        setAnimation('idle');
        setEmotion('neutral');
      }
    }
  }, [
    isLoaded,
    isLoading,
    isRecording,
    isProcessing,
    streamingText,
    effectivelySpeaking,
    toolExecutionState.isActive,
    currentAnimation,
    setAnimation,
    setEmotion,
  ]);

  // Track if intro has been spoken for this mount
  const introSpokenRef = useRef(false);

  // Get a random intro phrase
  const getRandomIntroPhrase = useCallback(() => {
    const validPhrases = introductionPhrases.filter(p => typeof p === 'string' && p.trim());
    if (validPhrases.length === 0) {
      return null;
    }
    return validPhrases[Math.floor(Math.random() * validPhrases.length)]?.trim() || null;
  }, [introductionPhrases]);

  // NOTE: Intro phrases are pre-generated at agent creation time, not at component mount.

  // Entrance animation when avatar loads
  // NOTE: Wave animation is triggered by {action:wave} marker in the intro phrase text,
  // not hardcoded here. The TTS response includes an animation timeline that triggers animations.
  useEffect(() => {
    if (isLoaded && phase === 'entering') {
      // Transition to listening after entrance
      // The greeting animation will be triggered by the TTS animation timeline
      const timer = setTimeout(() => {
        setPhase('listening');
        onIntroReady?.();
      }, 4000);

      return () => clearTimeout(timer);
    }
  }, [isLoaded, phase, onIntroReady]);

  // Separate effect to handle intro phrases (including late-arriving ones)
  // This queues the intro when phrases are available and avatar is loaded
  // Uses module-level Map to track across HMR and component remounts
  // Uses a small delay to let state stabilize (fixes race condition with overlay window)
  useEffect(() => {
    const alreadyQueued = agentId ? wasIntroQueued(agentId, sessionId) : false;
    console.log(
      `[AvatarMode] Intro check: isLoaded=${isLoaded} hasExisting=${hasExistingMessages} queued=${alreadyQueued} phrases=${introductionPhrases.length} agentId=${agentId}`
    );

    // Early exit if already queued or missing required data
    if (alreadyQueued || introductionPhrases.length === 0 || !agentId || !isLoaded) {
      return;
    }

    // Use a small delay to let state stabilize across windows
    // This fixes race condition where hasExistingMessages flickers during overlay init
    const timer = setTimeout(() => {
      const stillNotQueued = agentId ? !wasIntroQueued(agentId, sessionId) : true;
      if (!stillNotQueued) {
        console.log('[AvatarMode] Intro already queued by another window/effect');
        return;
      }

      // Re-check hasExistingMessages after delay (it may have stabilized)
      // Note: We can't access the latest hasExistingMessages here due to closure,
      // but the delay allows the parent component to stabilize and re-trigger this effect
      if (hasExistingMessages) {
        console.log('[AvatarMode] Skipping intro - has existing messages');
        return;
      }

      const phrase = getRandomIntroPhrase();
      console.log('[AvatarMode] Got random phrase:', phrase?.slice(0, 30));
      if (phrase) {
        introSpokenRef.current = true;
        trackIntroQueued(agentId, sessionId);
        console.log('[AvatarMode] Queuing intro:', phrase.slice(0, 30));
        queueSpeech(phrase, 'intro');
      }
    }, 150); // 150ms delay to let state stabilize

    return () => clearTimeout(timer);
  }, [
    isLoaded,
    hasExistingMessages,
    introductionPhrases,
    getRandomIntroPhrase,
    queueSpeech,
    agentId,
    sessionId,
  ]);

  // Queue quick acknowledgment when loading starts (user submitted text)
  // This provides immediate audio feedback while waiting for LLM response
  const wasLoadingRef = useRef(false);
  const ACKNOWLEDGMENTS = ['On it!', 'Let me think...', 'Working on it...', 'Got it!'];
  useEffect(() => {
    // Only trigger on transition from not-loading to loading
    if (isLoading && !wasLoadingRef.current && !isPlayingIntro && !isTTSPlaying) {
      const ack = ACKNOWLEDGMENTS[Math.floor(Math.random() * ACKNOWLEDGMENTS.length)];
      queueSpeech(ack, 'ack');
    }
    wasLoadingRef.current = isLoading;
  }, [isLoading, isPlayingIntro, isTTSPlaying, queueSpeech]);

  // Queue tool reason when it changes (auto-narrate what the agent is doing)
  const lastSpokenReasonRef = useRef<string | null>(null);
  useEffect(() => {
    if (!currentToolReason) return;
    if (lastSpokenReasonRef.current === currentToolReason) return;
    lastSpokenReasonRef.current = currentToolReason;
    queueSpeech(currentToolReason, 'tool');
  }, [currentToolReason, queueSpeech]);

  // =========== SENTENCE-BOUNDARY TTS (OpenAI-style streaming) ===========
  // Queue complete sentences for TTS as they stream in, don't wait for full response
  // This dramatically reduces perceived latency - first TTS starts after ~first sentence
  // SKIP when voice server loop handles streaming TTS via websocket
  const sentenceBufferRef = useRef('');
  const lastProcessedLengthRef = useRef(0);

  useEffect(() => {
    // Skip when voice server loop handles streaming TTS via websocket
    if (disableSpeechQueue) return;
    const text = streamingText?.trim() ?? '';
    // Skip JSON system messages
    if (text.startsWith('{') || text.startsWith('[')) return;

    // Get only the new text since last processing
    const newText = text.slice(lastProcessedLengthRef.current);
    if (!newText) return;

    lastProcessedLengthRef.current = text.length;
    const buffer = sentenceBufferRef.current + newText;

    // Check for sentence boundary (supports English and CJK punctuation)
    // English: . ! ?
    // Chinese/Japanese: 。！？
    // Korean also uses 。but often uses Western punctuation
    const sentenceMatch = buffer.match(/^(.*?[.!?。！？])(\s*)(.*)/s);
    if (sentenceMatch) {
      const [, sentence, , remaining] = sentenceMatch;
      const cleanSentence = sentence.trim();
      if (cleanSentence && cleanSentence.length > 2) {
        queueSpeech(cleanSentence, 'thought');
      }
      sentenceBufferRef.current = remaining || '';
    } else if (buffer.split(/\s+/).length > 15) {
      // Fallback: chunk at word boundary after 15 words to avoid very long waits
      const words = buffer.split(/\s+/);
      const chunk = words.slice(0, 12).join(' ');
      if (chunk.trim()) {
        queueSpeech(chunk, 'thought');
      }
      sentenceBufferRef.current = words.slice(12).join(' ');
    } else {
      sentenceBufferRef.current = buffer;
    }
  }, [streamingText, queueSpeech, disableSpeechQueue]);

  // Flush remaining buffer when streaming stops (response complete)
  const wasStreamingRef = useRef(false);
  useEffect(() => {
    // Skip when voice server loop handles streaming TTS via websocket
    if (disableSpeechQueue) return;
    const isStreaming = Boolean(streamingText?.trim());
    if (wasStreamingRef.current && !isStreaming) {
      // Streaming just stopped - flush any remaining text
      const remaining = sentenceBufferRef.current.trim();
      if (remaining && !remaining.startsWith('{') && !remaining.startsWith('[')) {
        queueSpeech(remaining, 'thought');
      }
      sentenceBufferRef.current = '';
      lastProcessedLengthRef.current = 0;
    }
    wasStreamingRef.current = isStreaming;
  }, [streamingText, queueSpeech, disableSpeechQueue]);

  // =========== BARGE-IN SUPPORT (VAD-style) ===========
  // Stop TTS when user starts speaking - allows natural interruption
  // IMPORTANT: In avatar mode with continuous listening, isRecording is always true.
  // We use micAudioLevel (not audioLevel) to detect actual user speech during TTS playback.
  // audioLevel switches to ttsAudioLevel when TTS is playing, which would incorrectly trigger barge-in.
  const BARGE_IN_AUDIO_THRESHOLD = 0.05; // Minimum audio level to trigger barge-in
  useEffect(() => {
    // Only trigger barge-in if user is actually speaking (has mic audio above threshold)
    const userActuallySpeaking = isRecording && micAudioLevel > BARGE_IN_AUDIO_THRESHOLD;
    if (userActuallySpeaking && isTTSPlaying) {
      console.log(
        '[AvatarModeContainer] Barge-in detected! micAudioLevel:',
        micAudioLevel.toFixed(3)
      );
      // Stop current playback
      onStopTTS?.();
      // Clear the speech queue - user interrupted, start fresh
      setSpeechQueue([]);
      isProcessingSpeechRef.current = false;
    }
  }, [isRecording, micAudioLevel, isTTSPlaying, onStopTTS]);

  // =========== USER MESSAGE QUEUE MANAGEMENT ===========
  // Add new user messages to the queue immediately when they arrive
  const lastQueuedMessageRef = useRef<string | null>(null);
  useEffect(() => {
    const text = lastUserMessage?.trim();
    if (!text) return;
    if (text === lastQueuedMessageRef.current) return;
    lastQueuedMessageRef.current = text;

    const newMessage: UserMessageItem = {
      id: crypto.randomUUID(),
      text,
      timestamp: Date.now(),
      fading: false,
    };
    setUserMessageQueue(prev => [...prev, newMessage]);
  }, [lastUserMessage]);

  // Also add voice transcriptions to the queue
  const lastQueuedTranscriptionRef = useRef<string | null>(null);
  useEffect(() => {
    const text = voiceTranscription?.trim();
    if (!text) return;
    if (text === lastQueuedTranscriptionRef.current) return;
    lastQueuedTranscriptionRef.current = text;

    const newMessage: UserMessageItem = {
      id: crypto.randomUUID(),
      text,
      timestamp: Date.now(),
      fading: false,
    };
    setUserMessageQueue(prev => [...prev, newMessage]);
  }, [voiceTranscription]);

  // Timer to manage message fading and removal
  useEffect(() => {
    if (userMessageQueue.length === 0) return;

    const interval = setInterval(() => {
      const now = Date.now();
      setUserMessageQueue(prev =>
        prev
          .map(msg => {
            const age = now - msg.timestamp;
            // Start fading after MESSAGE_DISPLAY_MS
            if (age >= MESSAGE_DISPLAY_MS && !msg.fading) {
              return { ...msg, fading: true };
            }
            return msg;
          })
          // Remove messages that have finished fading
          .filter(msg => {
            const age = now - msg.timestamp;
            return age < MESSAGE_DISPLAY_MS + MESSAGE_FADE_MS;
          })
      );
    }, 100);

    return () => clearInterval(interval);
  }, [userMessageQueue.length]);

  // Use the animation from the controller directly - it's set by setAnimation() calls
  // This includes entrance animations (walking, greeting), tool execution animations, and phase-based animations
  const resolvedAnimation = currentAnimation;

  // Get the VRM model path - use getAssetPath for correct scoping in remote mode
  const modelInfo = getAvatarModel(avatarModel);
  const rawPath = modelInfo?.path ?? AVATAR_MODELS[0].path;
  // Remove leading slash for getAssetPath (e.g., '/models/aglit.vrm' -> 'models/aglit.vrm')
  const modelPath = getAssetPath(rawPath.startsWith('/') ? rawPath.slice(1) : rawPath);

  // Stable callback for avatar load - prevents useEffect re-runs in VRMAvatar
  const handleAvatarLoad = useCallback(() => {
    setIsLoaded(true);
  }, []);

  return (
    <div
      ref={containerRef}
      className={`relative w-full h-full bg-gradient-to-b from-slate-800 to-slate-900 rounded-lg overflow-hidden ${compact ? '' : 'min-h-[400px]'}`}
      style={{ flex: '1 1 auto' }}
    >
      {/* Avatar area - full size, camera handles centering */}
      <div className="absolute inset-0">
        {/* VRM Avatar Canvas */}
        <AvatarScene
          modelPath={modelPath}
          emotion={currentEmotion}
          animation={resolvedAnimation}
          isSpeaking={effectivelySpeaking}
          audioLevel={audioLevel}
          sceneState={sceneState}
          sceneId={avatarScene}
          phonemeSchedule={phonemeSchedule}
          audioStartTime={audioStartTime}
          onLoad={handleAvatarLoad}
          onProgress={setLoadingProgress}
          onAnimationComplete={wrappedOnAnimationComplete}
        />

        {/* Thought Bubble - temporarily hidden */}
        {/* TODO: Re-enable when thought bubble design is finalized */}
        {/* {phase === 'thinking' && !isTTSPlaying && !currentToolReason && (
          <ThoughtBubble
            text={thoughtBubbleText || 'Thinking...'}
            position="top-left"
            isVisible={true}
          />
        )} */}

        {/* Loading indicator - 0-100% progress bar */}
        {!isLoaded && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/95 gap-3">
            <div className="w-48 h-1.5 rounded-full bg-slate-700/50 overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-300 ease-out"
                style={{
                  width: `${loadingProgress}%`,
                  background: 'linear-gradient(90deg, #3b82f6, #2dd4bf)',
                }}
              />
            </div>
            <span className="text-slate-400 text-xs font-medium">
              {loadingProgress > 0 ? `${loadingProgress}%` : 'Loading...'}
            </span>
          </div>
        )}

        {/* Left sidebar: tool details panel (only shown when pending approval) - clickable */}
        {showApprovalActions && pendingToolApproval?.tool && (
          <div
            className="absolute top-3 left-3 w-64 min-[600px]:w-72 min-[800px]:w-80 pointer-events-auto cursor-pointer"
            onClick={() => onViewApprovalDetails?.()}
            role="button"
            tabIndex={0}
            onKeyDown={e => e.key === 'Enter' && onViewApprovalDetails?.()}
          >
            <div className="bg-slate-800/95 backdrop-blur-sm rounded-lg border border-amber-500/30 p-3 shrink-0 hover:bg-slate-700/95 transition-colors">
              <div className="flex items-center gap-2 mb-2">
                <div className="w-6 h-6 rounded-full bg-amber-500/20 flex items-center justify-center">
                  <svg
                    className="w-3.5 h-3.5 text-amber-400"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                    />
                  </svg>
                </div>
                <div className="flex-1 min-w-0">
                  <h4 className="text-white text-sm font-medium truncate">
                    {pendingToolApproval.tool.displayName || pendingToolApproval.tool.name}
                  </h4>
                  <p className="text-amber-400 text-xs">Awaiting approval · Click for details</p>
                </div>
              </div>
              {/* Tool arguments - compact display */}
              {pendingToolApproval.tool.arguments &&
                Object.keys(pendingToolApproval.tool.arguments).length > 0 && (
                  <div className="mt-2 bg-slate-900/50 rounded p-2 max-h-32 overflow-y-auto text-xs font-mono">
                    {Object.entries(pendingToolApproval.tool.arguments)
                      .filter(([key]) => key !== 'x_aglit_tool_reason')
                      .slice(0, 5) // Show max 5 arguments
                      .map(([key, value]) => (
                        <div key={key} className="flex gap-2 mb-1 last:mb-0">
                          <span className="text-slate-400 shrink-0">{key}:</span>
                          <span className="text-slate-200 truncate">
                            {typeof value === 'string'
                              ? value.slice(0, 50)
                              : JSON.stringify(value).slice(0, 50)}
                            {(typeof value === 'string'
                              ? value.length
                              : JSON.stringify(value).length) > 50
                              ? '...'
                              : ''}
                          </span>
                        </div>
                      ))}
                    {Object.keys(pendingToolApproval.tool.arguments).filter(
                      k => k !== 'x_aglit_tool_reason'
                    ).length > 5 && (
                      <div className="text-slate-500 mt-1">
                        +
                        {Object.keys(pendingToolApproval.tool.arguments).filter(
                          k => k !== 'x_aglit_tool_reason'
                        ).length - 5}{' '}
                        more...
                      </div>
                    )}
                  </div>
                )}
            </div>
          </div>
        )}

        {/* Stacked approval buttons - top right corner */}
        {showApprovalActions && (
          <div className="absolute right-3 top-3 flex flex-col gap-1.5 pointer-events-auto z-20 w-28">
            <button
              type="button"
              onClick={() => onApprovePendingTool?.()}
              disabled={isApproving || isRejecting}
              className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
              style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
            >
              <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-3 py-1.5 text-center text-xs font-semibold text-blue-200">
                {isApproving ? '...' : 'Approve'}
              </div>
            </button>
            <button
              type="button"
              onClick={() => onApproveAllTools?.()}
              disabled={isApproving || isRejecting}
              className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
              style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
            >
              <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-3 py-1.5 text-center text-xs font-semibold text-blue-200">
                Approve All
              </div>
            </button>
            <button
              type="button"
              onClick={() => onRejectPendingTool?.()}
              disabled={isApproving || isRejecting}
              className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
              style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
            >
              <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-3 py-1.5 text-center text-xs font-semibold text-blue-200">
                {isRejecting ? '...' : 'Reject'}
              </div>
            </button>
          </div>
        )}

        {/* User messages - queue of messages that fade away (right side) */}
        {(userMessageQueue.length > 0 || hasMultipleSpeakers(speakerSegments)) && (
          <div
            className={`absolute right-3 ${showApprovalActions ? 'top-28' : 'top-3'} max-w-[320px] max-h-[250px] overflow-y-auto pointer-events-none space-y-2 scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-transparent`}
          >
            {hasMultipleSpeakers(speakerSegments)
              ? // Multiple speakers detected - show each with User 1, User 2 labels
                speakerSegments.map((segment, index) => {
                  const color = getSpeakerColor(segment.speaker);
                  return (
                    <div
                      key={`${segment.speaker}-${index}`}
                      className={`bg-black/60 backdrop-blur-sm rounded-lg px-3 py-2 border ${color.border} animate-in fade-in slide-in-from-right-4 duration-300`}
                    >
                      <div className="flex items-start gap-2 justify-end">
                        <span className="text-white/90 text-sm leading-snug text-right">
                          {segment.text}
                        </span>
                        <span className={`${color.text} font-medium text-xs shrink-0`}>
                          {formatSpeakerLabel(segment.speaker)}
                        </span>
                      </div>
                    </div>
                  );
                })
              : // Queue of user messages with fade-out
                userMessageQueue.map(msg => (
                  <div
                    key={msg.id}
                    className={`bg-black/60 backdrop-blur-sm rounded-lg px-3 py-2 border border-slate-600/30 animate-in fade-in slide-in-from-right-4 duration-300 transition-opacity ${msg.fading ? 'opacity-0' : 'opacity-100'}`}
                    style={{ transitionDuration: `${MESSAGE_FADE_MS}ms` }}
                  >
                    <div className="flex items-start gap-2">
                      <span className="text-blue-400 font-medium text-xs shrink-0">You:</span>
                      <span className="text-white/90 text-sm leading-snug">{msg.text}</span>
                    </div>
                  </div>
                ))}
          </div>
        )}

        {/* Voice error display - inside avatar area */}
        {voiceError && (
          <div className="absolute bottom-4 left-1/2 transform -translate-x-1/2 max-w-md z-10">
            <div className="flex items-center gap-2 bg-red-500/20 text-red-400 px-4 py-2 rounded-lg text-sm border border-red-500/30 backdrop-blur-sm">
              <svg
                className="w-4 h-4 flex-shrink-0"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z"
                />
              </svg>
              {voiceError}
            </div>
          </div>
        )}
      </div>

      {/* Bottom UI panel - absolute positioned at bottom */}
      {(showFollowUpList || shouldRenderDialog) && (
        <div className="absolute bottom-0 left-0 right-0 pointer-events-none animate-in fade-in slide-in-from-bottom-4 duration-300">
          {/* Game-style choices panel - right side, above dialog */}
          {showFollowUpList && (
            <div className="mx-2 mb-2 flex justify-end">
              <div className="pointer-events-auto flex flex-col gap-1 w-44 shrink-0">
                {(() => {
                  const startIdx = choicePage * CHOICES_PER_PAGE;
                  const pageItems = trimmedFollowUps.slice(startIdx, startIdx + CHOICES_PER_PAGE);
                  const totalPages = Math.ceil(trimmedFollowUps.length / CHOICES_PER_PAGE);
                  const hasMultiplePages = totalPages > 1;
                  return (
                    <div className="relative">
                      {/* Left floating arrow */}
                      {hasMultiplePages && choicePage > 0 && (
                        <button
                          type="button"
                          onClick={() => setChoicePage(p => p - 1)}
                          className="absolute -left-7 top-1/2 -translate-y-1/2 w-5 h-10 rounded-l-md bg-slate-800/70 hover:bg-slate-700/90 flex items-center justify-center border-l border-y border-slate-600/40 transition-colors"
                        >
                          <ChevronLeft className="w-4 h-4 text-slate-400" />
                        </button>
                      )}

                      {/* Choice buttons */}
                      <div className="flex flex-col gap-1.5">
                        {pageItems.map((phrase, index) => (
                          <button
                            key={`${phrase}-${index}`}
                            type="button"
                            onClick={() => onSuggestionSelect?.(phrase)}
                            className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform"
                            style={{ background: 'linear-gradient(135deg, #06b6d4, #0891b2)' }}
                            title={phrase}
                          >
                            <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-2 text-left text-sm font-medium text-cyan-200 truncate">
                              {startIdx + index + 1}. {phrase}
                            </div>
                          </button>
                        ))}
                      </div>

                      {/* Right floating arrow */}
                      {hasMultiplePages && choicePage < totalPages - 1 && (
                        <button
                          type="button"
                          onClick={() => setChoicePage(p => p + 1)}
                          className="absolute -right-7 top-1/2 -translate-y-1/2 w-5 h-10 rounded-r-md bg-slate-800/70 hover:bg-slate-700/90 flex items-center justify-center border-r border-y border-slate-600/40 transition-colors"
                        >
                          <ChevronRight className="w-4 h-4 text-slate-400" />
                        </button>
                      )}

                      {/* Page indicator dots */}
                      {hasMultiplePages && (
                        <div className="flex justify-center gap-2 mt-2">
                          {Array.from({ length: totalPages }).map((_, i) => (
                            <button
                              key={i}
                              type="button"
                              onClick={() => setChoicePage(i)}
                              className={`w-2.5 h-2.5 rounded-full transition-all ${
                                i === choicePage
                                  ? 'bg-cyan-400 scale-110 ring-2 ring-cyan-400/50'
                                  : 'bg-slate-500 hover:bg-slate-400'
                              }`}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          )}
          {/* Dialog box - full width at bottom */}
          <div className="mx-2 mb-2">
            {shouldRenderDialog && (
              <div className="pointer-events-auto">
                {/* Outer frame border - clickable when pending approval */}
                <div
                  className={`relative rounded-lg p-[2px] ${showApprovalActions ? 'cursor-pointer hover:opacity-90 transition-opacity' : ''}`}
                  style={{
                    background: 'linear-gradient(135deg, #3b82f6, #1e40af, #3b82f6)',
                  }}
                  onClick={showApprovalActions ? () => onViewApprovalDetails?.() : undefined}
                  role={showApprovalActions ? 'button' : undefined}
                  tabIndex={showApprovalActions ? 0 : undefined}
                  onKeyDown={
                    showApprovalActions
                      ? e => e.key === 'Enter' && onViewApprovalDetails?.()
                      : undefined
                  }
                >
                  {/* Inner dialog box */}
                  <div className="bg-slate-900/95 backdrop-blur-sm rounded-md px-5 py-3">
                    {/* Speaker name tag */}
                    <div className="absolute -top-3 left-4">
                      <div
                        className="px-3 py-1 rounded text-xs font-semibold text-white"
                        style={{
                          background: 'linear-gradient(135deg, #3b82f6, #1e40af)',
                          boxShadow: '0 2px 8px rgba(59, 130, 246, 0.4)',
                        }}
                      >
                        {agentName}
                      </div>
                    </div>
                    {/* Dialog text - assistant response only */}
                    <div
                      ref={dialogScrollRef}
                      className="text-white/95 text-sm leading-relaxed h-[80px] overflow-y-auto scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-transparent"
                    >
                      {effectiveDialogText}
                      {showApprovalActions && (
                        <span className="text-sky-400/70 text-xs ml-2">(click for details)</span>
                      )}
                    </div>
                    {/* Thinking indicator when processing and queue is empty */}
                    {isProcessing && speechQueue.length === 0 && !isTTSPlaying && (
                      <div className="flex items-center gap-1 mt-2">
                        <div
                          className="w-1.5 h-1.5 bg-blue-400 rounded-full animate-bounce"
                          style={{ animationDelay: '0ms' }}
                        />
                        <div
                          className="w-1.5 h-1.5 bg-blue-400 rounded-full animate-bounce"
                          style={{ animationDelay: '150ms' }}
                        />
                        <div
                          className="w-1.5 h-1.5 bg-blue-400 rounded-full animate-bounce"
                          style={{ animationDelay: '300ms' }}
                        />
                      </div>
                    )}
                    {/* Corner decorations */}
                    <div className="absolute top-1 left-1 w-2 h-2 border-l-2 border-t-2 border-blue-500/50 rounded-tl" />
                    <div className="absolute top-1 right-1 w-2 h-2 border-r-2 border-t-2 border-blue-500/50 rounded-tr" />
                    <div className="absolute bottom-1 left-1 w-2 h-2 border-l-2 border-b-2 border-blue-500/50 rounded-bl" />
                    <div className="absolute bottom-1 right-1 w-2 h-2 border-r-2 border-b-2 border-blue-500/50 rounded-br" />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
});

export default AvatarModeContainer;
