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
import { ChevronLeft, ChevronRight, ExternalLink, Maximize2, Monitor } from 'lucide-react';

import { AvatarScene } from './AvatarScene';
// import { ThoughtBubble } from './ThoughtBubble'; // Temporarily disabled
import { useAvatarController } from './useAvatarController';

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
  /** Example phrases to show when idle */
  examplePhrases?: string[];
  /** Whether to show example phrases */
  showExamplePhrases?: boolean;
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
  isLoading = false,
  liveStreams = [],
  onStreamClick,
  voiceTranscription,
  lastUserMessage,
  speakerSegments = [],
  voiceAssistantResponse: _voiceAssistantResponse,
  voiceError,
  agentName = 'Assistant',
  examplePhrases = [],
  showExamplePhrases = false,
  suggestedFollowUps = [],
  onSuggestionSelect,
  pendingToolApproval,
  isAgentModeEnabled = false,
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
  initialSceneState,
  avatarModelOverride,
  avatarSceneOverride,
}: AvatarModeContainerProps) {
  const { t } = useTypedTranslation();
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

  // Handler to enable the floating avatar overlay mode
  const handleEnableOverlay = useCallback(() => {
    const electronAPI = (
      window as unknown as {
        electronAPI?: {
          avatarMode?: {
            enable: (agentId: string, sessionId?: string | null) => Promise<{ success: boolean }>;
          };
        };
      }
    ).electronAPI;
    if (electronAPI?.avatarMode?.enable) {
      electronAPI.avatarMode
        .enable(agentId ?? 'root-agent', sessionId ?? null)
        .then(result => {
          if (result.success) {
            console.log('[AvatarMode] Overlay enabled successfully');
          } else {
            console.warn('[AvatarMode] Failed to enable overlay');
          }
        })
        .catch(err => {
          console.error('[AvatarMode] Error enabling overlay:', err);
        });
    } else {
      console.warn('[AvatarMode] Avatar overlay API not available');
    }
  }, [agentId, sessionId]);

  // Track greeting completion to prevent animation loop
  const greetingCompletedRef = useRef(false);

  // Wrap onAnimationComplete to track greeting completion
  const wrappedOnAnimationComplete = useCallback(
    (animation: string) => {
      if (animation === 'greeting') {
        greetingCompletedRef.current = true;
      }
      baseOnAnimationComplete(animation as any);
    },
    [baseOnAnimationComplete]
  );

  // =========== QUEUE SPEECH CALLBACK ===========
  // Add text to speech queue - skips empty/JSON strings
  const queueSpeech = useCallback((text: string, priority: SpeechPriority) => {
    const trimmed = text?.trim();
    if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('[')) {
      return;
    }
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
          const audioPath = (result.data as { audioPath?: string } | undefined)?.audioPath;
          if (audioPath) {
            console.log('[SpeechQueue] Playing audio');
            await onPlayTTSRef.current?.(audioPath);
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

  // Clear isPlayingIntro when TTS playback actually finishes
  // This is separate from the speech queue processor because onPlayTTS returns
  // after queuing audio, not after playback completes
  const wasTTSPlayingRef = useRef(false);
  useEffect(() => {
    if (isTTSPlaying) {
      wasTTSPlayingRef.current = true;
    } else if (wasTTSPlayingRef.current && isPlayingIntro) {
      // TTS just finished playing and we were in intro mode
      setIsPlayingIntro(false);
      wasTTSPlayingRef.current = false;
    }
  }, [isTTSPlaying, isPlayingIntro]);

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

  const trimmedExamplePhrases = useMemo(
    () =>
      examplePhrases
        .map(phrase => (typeof phrase === 'string' ? phrase.trim() : ''))
        .filter(Boolean),
    [examplePhrases]
  );
  const trimmedFollowUps = useMemo(
    () =>
      suggestedFollowUps
        .map(phrase => (typeof phrase === 'string' ? phrase.trim() : ''))
        .filter(Boolean),
    [suggestedFollowUps]
  );
  // Hide example phrases when user has sent a message (voice or text)
  const hasUserMessage = userMessageQueue.length > 0 || isProcessing || isLoading;

  // Only show example phrases after avatar is loaded, walk-in complete, and no user message
  const showExampleList =
    showExamplePhrases &&
    trimmedExamplePhrases.length > 0 &&
    isLoaded &&
    phase !== 'entering' &&
    !hasUserMessage;
  const showFollowUpList =
    trimmedFollowUps.length > 0 && isLoaded && phase !== 'entering' && !hasUserMessage;

  const showApprovalActions = Boolean(
    pendingToolApproval && pendingToolApproval.status === 'pending'
  );
  const approvalActionsDisabled = isApproving || isRejecting;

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

  // Get the most recent user message for dialog display
  const latestUserMessage = userMessageQueue[userMessageQueue.length - 1]?.text;

  // Dialog displays: approval text, queue dialog text, tool reason, streaming text, or empty
  // Use multiple fallbacks to ensure dialog shows something when content is available
  const displayDialogText =
    approvalDialogText || dialogText || currentToolReason || streamingText || '';

  // Show dialog when there's assistant text OR user message
  const shouldRenderDialog = Boolean(displayDialogText || showApprovalActions || latestUserMessage);

  // Auto-scroll dialog when content changes
  useEffect(() => {
    if (dialogScrollRef.current) {
      dialogScrollRef.current.scrollTop = dialogScrollRef.current.scrollHeight;
    }
  }, [displayDialogText]);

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

    // Intro = greeting animation, no exceptions
    // Only set if not already playing greeting AND hasn't completed yet
    if (isPlayingIntro && !greetingCompletedRef.current) {
      if (currentAnimation !== 'greeting') {
        setAnimation('greeting');
      }
      return;
    }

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
    isPlayingIntro,
    toolExecutionState.isActive,
    currentAnimation,
    setAnimation,
    setEmotion,
  ]);

  // Track if intro has been spoken for this mount
  const introSpokenRef = useRef(false);
  // Track if greeting animation has been started (prevent re-triggering)
  const greetingStartedRef = useRef(false);

  // Get a random intro phrase
  const getRandomIntroPhrase = useCallback(() => {
    const validPhrases = introductionPhrases.filter(p => typeof p === 'string' && p.trim());
    if (validPhrases.length === 0) {
      return null;
    }
    return validPhrases[Math.floor(Math.random() * validPhrases.length)]?.trim() || null;
  }, [introductionPhrases]);

  // NOTE: Intro phrases are pre-generated at agent creation time, not at component mount.

  // Track if we've successfully queued an intro phrase (not just attempted)
  const introQueuedRef = useRef(false);

  // Entrance animation when avatar loads
  useEffect(() => {
    if (isLoaded && phase === 'entering') {
      // Only start greeting animation once per mount
      if (!greetingStartedRef.current) {
        greetingStartedRef.current = true;
        setAnimation('greeting');

        // Try to queue intro phrase for new sessions (no existing messages)
        if (!introSpokenRef.current && !hasExistingMessages) {
          const phrase = getRandomIntroPhrase();
          if (phrase) {
            introSpokenRef.current = true;
            introQueuedRef.current = true;
            console.log('[AvatarMode] Queuing intro:', phrase.slice(0, 30));
            queueSpeech(phrase, 'intro');
          }
          // Note: Don't set introSpokenRef if no phrase - we'll try again when phrases arrive
        }
      }

      // Transition to listening after entrance - don't override animation here
      // The phase transition effect will handle animation based on speaking state
      const timer = setTimeout(() => {
        setPhase('listening');
        onIntroReady?.();
      }, 4000);

      return () => clearTimeout(timer);
    }
  }, [
    isLoaded,
    phase,
    setAnimation,
    onIntroReady,
    getRandomIntroPhrase,
    queueSpeech,
    hasExistingMessages,
    introductionPhrases,
  ]);

  // Separate effect to handle late-arriving intro phrases
  // This queues the intro if phrases arrive after the avatar has already loaded
  useEffect(() => {
    // Only run if:
    // 1. Avatar is loaded
    // 2. No existing messages (new session)
    // 3. Haven't queued an intro yet
    // 4. Phrases are now available
    if (
      isLoaded &&
      !hasExistingMessages &&
      !introQueuedRef.current &&
      introductionPhrases.length > 0
    ) {
      const phrase = getRandomIntroPhrase();
      if (phrase) {
        introSpokenRef.current = true;
        introQueuedRef.current = true;
        console.log('[AvatarMode] Queuing late intro:', phrase.slice(0, 30));
        queueSpeech(phrase, 'intro');
      }
    }
  }, [isLoaded, hasExistingMessages, introductionPhrases, getRandomIntroPhrase, queueSpeech]);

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
  const sentenceBufferRef = useRef('');
  const lastProcessedLengthRef = useRef(0);

  useEffect(() => {
    const text = streamingText?.trim() ?? '';
    // Skip JSON system messages
    if (text.startsWith('{') || text.startsWith('[')) return;

    // Get only the new text since last processing
    const newText = text.slice(lastProcessedLengthRef.current);
    if (!newText) return;

    lastProcessedLengthRef.current = text.length;
    const buffer = sentenceBufferRef.current + newText;

    // Check for sentence boundary (. ! ? followed by space or end)
    const sentenceMatch = buffer.match(/^(.*?[.!?])(\s+|$)(.*)/s);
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
  }, [streamingText, queueSpeech]);

  // Flush remaining buffer when streaming stops (response complete)
  const wasStreamingRef = useRef(false);
  useEffect(() => {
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
  }, [streamingText, queueSpeech]);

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
      className="relative w-full h-full min-h-[400px] bg-gradient-to-b from-slate-800 to-slate-900 rounded-lg overflow-hidden"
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

        {/* Floating overlay mode button - top-right corner */}
        <button
          type="button"
          onClick={handleEnableOverlay}
          className="absolute top-3 right-3 p-2 rounded-lg bg-slate-800/80 hover:bg-slate-700 border border-slate-600/50 text-slate-300 hover:text-white transition-all duration-200 group z-10"
          title="Enable floating overlay mode"
        >
          <ExternalLink className="w-4 h-4 group-hover:scale-110 transition-transform" />
        </button>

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

        {/* Mini livestream dock - top left corner, responsive sizing */}
        {liveStreams.length > 0 && (
          <div className="absolute top-3 left-3 flex gap-2">
            {liveStreams.slice(0, 3).map(stream => (
              <button
                key={stream.streamId}
                onClick={() => onStreamClick?.(stream.streamId)}
                className="relative group w-20 h-14 min-[600px]:w-24 min-[600px]:h-[4.5rem] min-[800px]:w-28 min-[800px]:h-20 bg-slate-800/90 hover:bg-slate-700 rounded-lg overflow-hidden border border-slate-600/50 transition-all duration-200"
                title={stream.windowName || stream.appName || 'Live stream'}
              >
                {/* App icon or placeholder */}
                {stream.appIcon ? (
                  <img src={stream.appIcon} alt="" className="w-full h-full object-contain p-1.5" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center">
                    <Monitor className="w-6 h-6 min-[600px]:w-7 min-[600px]:h-7 text-slate-400" />
                  </div>
                )}
                {/* Live indicator */}
                <div className="absolute top-1.5 right-1.5 w-2 h-2 bg-red-500 rounded-full animate-pulse" />
                {/* Expand icon on hover */}
                <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                  <Maximize2 className="w-5 h-5 text-white" />
                </div>
              </button>
            ))}
            {liveStreams.length > 3 && (
              <div className="w-20 h-14 min-[600px]:w-24 min-[600px]:h-[4.5rem] min-[800px]:w-28 min-[800px]:h-20 bg-slate-800/90 rounded-lg border border-slate-600/50 flex items-center justify-center text-slate-400 text-sm transition-all duration-200">
                +{liveStreams.length - 3}
              </div>
            )}
          </div>
        )}

        {/* User messages - queue of messages that fade away (right side) */}
        {(userMessageQueue.length > 0 || hasMultipleSpeakers(speakerSegments)) && (
          <div
            className={`absolute right-3 max-w-[320px] max-h-[250px] overflow-y-auto pointer-events-none space-y-2 scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-transparent ${liveStreams.length > 0 ? 'top-20 min-[600px]:top-24 min-[800px]:top-28' : 'top-3'}`}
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
                    <div className="flex items-start gap-2 justify-end">
                      <span className="text-white/90 text-sm leading-snug text-right">
                        {msg.text}
                      </span>
                      <span className="text-blue-400 font-medium text-xs shrink-0">You</span>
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
      {(showExampleList || showFollowUpList || showApprovalActions || shouldRenderDialog) && (
        <div className="absolute bottom-0 left-0 right-0 pointer-events-none animate-in fade-in slide-in-from-bottom-4 duration-300">
          {/* Game-style choices panel - right side, above dialog */}
          {(showApprovalActions || showExampleList || showFollowUpList) && (
            <div className="mx-2 mb-2 flex justify-end">
              <div className="pointer-events-auto flex flex-col gap-1.5 w-56 shrink-0">
                {showApprovalActions && (
                  <>
                    {!isAgentModeEnabled && onApproveAllTools && (
                      <button
                        type="button"
                        onClick={() => onApproveAllTools()}
                        className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform"
                        style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
                        title="Enable agent mode to automatically approve all tool executions"
                      >
                        <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-2 text-center text-sm font-semibold text-blue-200">
                          {t('common.toolDetail.approval.approveAll')}
                        </div>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onApprovePendingTool?.()}
                      disabled={approvalActionsDisabled}
                      className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
                      style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
                    >
                      <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-2 text-center text-sm font-semibold text-blue-200">
                        {isApproving
                          ? t('common.toolDetail.approval.approving')
                          : t('common.toolDetail.approval.approve')}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRejectPendingTool?.()}
                      disabled={approvalActionsDisabled}
                      className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
                      style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
                    >
                      <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-2 text-center text-sm font-semibold text-blue-200">
                        {isRejecting
                          ? t('common.toolDetail.approval.rejecting')
                          : t('common.toolDetail.approval.reject')}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onViewApprovalDetails?.()}
                      className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform"
                      style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
                    >
                      <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-2 text-center text-sm font-semibold text-blue-200">
                        Details
                      </div>
                    </button>
                  </>
                )}
                {showExampleList &&
                  (() => {
                    const startIdx = choicePage * CHOICES_PER_PAGE;
                    const pageItems = trimmedExamplePhrases.slice(
                      startIdx,
                      startIdx + CHOICES_PER_PAGE
                    );
                    const totalPages = Math.ceil(trimmedExamplePhrases.length / CHOICES_PER_PAGE);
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
                          {pageItems.map(phrase => (
                            <button
                              key={phrase}
                              type="button"
                              onClick={() => onSuggestionSelect?.(phrase)}
                              className="relative w-full rounded-md p-[1.5px] hover:scale-[1.02] active:scale-[0.98] transition-transform"
                              style={{ background: 'linear-gradient(135deg, #3b82f6, #1e40af)' }}
                              title={phrase}
                            >
                              <div className="bg-slate-900/90 backdrop-blur-sm rounded px-3 py-1.5 text-left text-xs font-medium text-blue-200 truncate">
                                {phrase}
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
                          <div className="flex justify-center gap-1.5 mt-2">
                            {Array.from({ length: totalPages }).map((_, i) => (
                              <button
                                key={i}
                                type="button"
                                onClick={() => setChoicePage(i)}
                                className={`w-1.5 h-1.5 rounded-full transition-all ${
                                  i === choicePage
                                    ? 'bg-blue-400 scale-125'
                                    : 'bg-slate-600 hover:bg-slate-500'
                                }`}
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                {showFollowUpList &&
                  (() => {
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
                          <div className="flex justify-center gap-1.5 mt-2">
                            {Array.from({ length: totalPages }).map((_, i) => (
                              <button
                                key={i}
                                type="button"
                                onClick={() => setChoicePage(i)}
                                className={`w-1.5 h-1.5 rounded-full transition-all ${
                                  i === choicePage
                                    ? 'bg-cyan-400 scale-125'
                                    : 'bg-slate-600 hover:bg-slate-500'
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
              <div className="pointer-events-none">
                {/* Outer frame border */}
                <div
                  className="relative rounded-lg p-[2px]"
                  style={{
                    background: 'linear-gradient(135deg, #3b82f6, #1e40af, #3b82f6)',
                  }}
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
                    {/* Dialog text - shows user message then assistant response */}
                    <div
                      ref={dialogScrollRef}
                      className="text-sm leading-relaxed h-[80px] overflow-y-auto scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-transparent pointer-events-auto space-y-2"
                    >
                      {/* User message */}
                      {latestUserMessage && (
                        <div className="text-blue-300/90">
                          <span className="text-blue-400 font-medium text-xs">You: </span>
                          {latestUserMessage}
                        </div>
                      )}
                      {/* Assistant response */}
                      {displayDialogText && (
                        <div className="text-white/95">{displayDialogText}</div>
                      )}
                    </div>
                    {/* Thinking indicator when processing and no response yet */}
                    {isProcessing && !displayDialogText && !isTTSPlaying && (
                      <div className="flex items-center gap-1.5 mt-2 text-slate-400 text-xs">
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
