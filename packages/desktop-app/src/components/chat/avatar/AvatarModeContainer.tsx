import type { SpeakerSegment } from '@/hooks/useAudioRecorder';
import { executeTool } from '@/hooks/useToolsAPI';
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
import { ChevronLeft, ChevronRight, Maximize2, Monitor } from 'lucide-react';

import { AvatarScene } from './AvatarScene';
import { ThoughtBubble } from './ThoughtBubble';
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

type AvatarPhase = 'entering' | 'listening' | 'thinking' | 'speaking' | 'idle';

interface AvatarModeContainerProps {
  sessionId: string;
  streamingText?: string;
  onExitAvatarMode?: () => void;
  audioLevel?: number;
  isRecording?: boolean;
  isProcessing?: boolean;
  /** Whether TTS audio is currently playing (for lip sync) */
  isTTSPlaying?: boolean;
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
  isRecording = false,
  isProcessing = false,
  isTTSPlaying = false,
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
  initialSceneState,
  avatarModelOverride,
  avatarSceneOverride,
}: AvatarModeContainerProps) {
  // Performance timing
  const mountTimeRef = useRef(Date.now());
  useEffect(() => {
    console.log('[AvatarModeContainer] Mounted at', new Date().toISOString());
    return () => {
      console.log('[AvatarModeContainer] Unmounted');
    };
  }, []);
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

  // =========== UNIFIED SPEECH QUEUE ===========
  // Single queue for all speech sources: intro, tool reason, LLM thoughts
  // Replaces the 3 independent TTS effects that caused race conditions
  type SpeechItem = { text: string; priority: 'intro' | 'tool' | 'thought'; id: string };
  const [speechQueue, setSpeechQueue] = useState<SpeechItem[]>([]);
  const isProcessingSpeechRef = useRef(false);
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
  } = useAvatarController(sessionId);

  // =========== QUEUE SPEECH CALLBACK ===========
  // Add text to speech queue - skips empty/JSON strings
  const queueSpeech = useCallback((text: string, priority: 'intro' | 'tool' | 'thought') => {
    const trimmed = text?.trim();
    if (!trimmed || trimmed.startsWith('{') || trimmed.startsWith('[')) {
      return;
    }
    console.log(`[AvatarModeContainer] Queueing speech (${priority}):`, trimmed.substring(0, 50));
    setSpeechQueue(prev => [...prev, { text: trimmed, priority, id: crypto.randomUUID() }]);
  }, []);

  // =========== SPEECH QUEUE PROCESSOR ===========
  // Single effect that processes the queue sequentially
  useEffect(() => {
    console.log('[AvatarModeContainer] Processor check:', {
      queueLength: speechQueue.length,
      isProcessing: isProcessingSpeechRef.current,
      hasAgentId: !!agentId,
      hasOnPlayTTS: !!onPlayTTS,
    });

    if (speechQueue.length === 0 || isProcessingSpeechRef.current || !agentId || !onPlayTTS) {
      return;
    }

    isProcessingSpeechRef.current = true;
    const current = speechQueue[0];
    console.log(
      `[AvatarModeContainer] Processing speech (${current.priority}):`,
      current.text.substring(0, 50)
    );

    // Update dialog to show what's being spoken
    setDialogText(current.text);

    void (async () => {
      try {
        console.log('[AvatarModeContainer] Calling executeTool for speak...');
        const result = await executeTool({
          toolName: 'p1_avatar',
          args: {
            action: 'speak',
            text: current.text,
            use_cached: current.priority === 'intro',
          },
          x_aglit_tool_reason: `UI: Speak ${current.priority}`,
          agentId,
          sessionId,
        });
        console.log('[AvatarModeContainer] executeTool result:', result.success, result.data);

        if (result.success) {
          const audioPath = (result.data as { audioPath?: string } | undefined)?.audioPath;
          if (audioPath) {
            console.log('[AvatarModeContainer] Playing TTS audio:', audioPath);
            await onPlayTTS(audioPath);
            console.log('[AvatarModeContainer] TTS playback finished');
          } else {
            console.log('[AvatarModeContainer] No audioPath in result');
          }
        } else {
          console.log('[AvatarModeContainer] executeTool failed:', result);
        }
      } catch (err) {
        console.error('[AvatarModeContainer] Speech error:', err);
      } finally {
        console.log('[AvatarModeContainer] Removing from queue, allowing next');
        setSpeechQueue(prev => prev.slice(1));
        isProcessingSpeechRef.current = false;
      }
    })();
  }, [speechQueue, agentId, sessionId, onPlayTTS]);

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
  // Only show example phrases after avatar is loaded and walk-in animation is complete
  const showExampleList =
    showExamplePhrases && trimmedExamplePhrases.length > 0 && isLoaded && phase !== 'entering';
  const showFollowUpList = trimmedFollowUps.length > 0 && isLoaded && phase !== 'entering';

  const showApprovalActions = Boolean(
    pendingToolApproval && pendingToolApproval.status === 'pending'
  );
  const approvalActionsDisabled = isApproving || isRejecting;

  // Thought bubble just shows "Thinking..." while waiting for LLM
  const thoughtBubbleText = null;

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

  // Dialog displays: current queue item text, approval text, or last spoken text
  const displayDialogText = approvalDialogText || dialogText || '';
  const shouldRenderDialog = Boolean(displayDialogText || showApprovalActions);

  // Auto-scroll dialog when content changes
  useEffect(() => {
    if (dialogScrollRef.current) {
      dialogScrollRef.current.scrollTop = dialogScrollRef.current.scrollHeight;
    }
  }, [displayDialogText]);

  // Effective speaking state - either from avatar controller or TTS playback
  const effectivelySpeaking = isSpeaking || isTTSPlaying;

  // Handle phase transitions based on state
  // Skip animation changes when tool execution animation is active (handled by useAvatarController)
  // Also skip during 'entering' phase to let entrance animation complete
  useEffect(() => {
    if (!isLoaded) return;

    // Don't override during entrance animation - let it complete first
    if (phase === 'entering') {
      return;
    }

    // Don't override animations when tool execution animation is active
    if (toolExecutionState.isActive) {
      return;
    }

    if (effectivelySpeaking) {
      setPhase('speaking');
      setAnimation('idle'); // Speaking uses lip sync, not a specific animation
    } else if (isProcessing || streamingText) {
      setPhase('thinking');
      setAnimation('thinking');
      setEmotion('thinking');
    } else if (isRecording) {
      setPhase('listening');
      setAnimation('listening');
      setEmotion('neutral');
    } else {
      setPhase('idle');
      setAnimation('idle');
      setEmotion('neutral');
    }
  }, [
    isLoaded,
    phase,
    isRecording,
    isProcessing,
    streamingText,
    effectivelySpeaking,
    toolExecutionState.isActive,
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
  useEffect(() => {
    if (isLoaded && phase === 'entering') {
      setAnimation('greeting');

      // Queue intro phrase only for new sessions (no existing messages)
      if (!introSpokenRef.current && !hasExistingMessages) {
        introSpokenRef.current = true;
        const phrase = getRandomIntroPhrase();
        if (phrase) {
          queueSpeech(phrase, 'intro');
        }
      }

      // Transition to listening after greeting
      const timer = setTimeout(() => {
        setAnimation('idle');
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
  ]);

  // Queue tool reason when it changes (auto-narrate what the agent is doing)
  const lastSpokenReasonRef = useRef<string | null>(null);
  useEffect(() => {
    console.log('[AvatarModeContainer] toolReason effect:', {
      currentToolReason: currentToolReason?.substring(0, 50),
      lastSpoken: lastSpokenReasonRef.current?.substring(0, 30),
    });
    if (!currentToolReason) return;
    if (lastSpokenReasonRef.current === currentToolReason) return;
    lastSpokenReasonRef.current = currentToolReason;
    console.log('[AvatarModeContainer] Queueing tool reason:', currentToolReason.substring(0, 50));
    queueSpeech(currentToolReason, 'tool');
  }, [currentToolReason, queueSpeech]);

  // Queue streaming text (LLM thoughts) as they arrive
  const lastSpokenResponseRef = useRef<string | null>(null);
  useEffect(() => {
    console.log('[AvatarModeContainer] streamingText effect:', {
      streamingText: streamingText?.substring(0, 50),
      lastSpoken: lastSpokenResponseRef.current?.substring(0, 30),
    });
    const text = streamingText?.trim();
    if (!text) return;
    if (text === lastSpokenResponseRef.current) return;
    lastSpokenResponseRef.current = text;
    console.log('[AvatarModeContainer] Queueing thought:', text.substring(0, 50));
    queueSpeech(text, 'thought');
  }, [streamingText, queueSpeech]);

  // Use the animation from the controller directly - it's set by setAnimation() calls
  // This includes entrance animations (walking, greeting), tool execution animations, and phase-based animations
  const resolvedAnimation = currentAnimation;

  // Get the VRM model path - use getAssetPath for correct scoping in remote mode
  const modelInfo = getAvatarModel(avatarModel);
  const rawPath = modelInfo?.path ?? AVATAR_MODELS[0].path;
  // Remove leading slash for getAssetPath (e.g., '/models/aglit.vrm' -> 'models/aglit.vrm')
  const modelPath = getAssetPath(rawPath.startsWith('/') ? rawPath.slice(1) : rawPath);

  useEffect(() => {
    if (!modelPath) {
      return;
    }
    fetch(modelPath, { cache: 'force-cache' }).catch(() => {
      // Ignore prefetch failures; loader will handle errors.
    });
  }, [modelPath]);

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full min-h-[400px] bg-gradient-to-b from-slate-800 to-slate-900 rounded-lg overflow-hidden"
      style={{ flex: '1 1 auto' }}
    >
      {/* VRM Avatar Canvas */}
      <AvatarScene
        modelPath={modelPath}
        emotion={currentEmotion}
        animation={resolvedAnimation}
        isSpeaking={effectivelySpeaking}
        audioLevel={audioLevel}
        sceneState={sceneState}
        sceneId={avatarScene}
        onLoad={() => {
          const loadTime = Date.now() - mountTimeRef.current;
          console.log(`[AvatarModeContainer] Avatar loaded in ${loadTime}ms`);
          setIsLoaded(true);
        }}
        onProgress={setLoadingProgress}
      />

      {/* Thought Bubble - shows during thinking phase, hides when speaking/tool active */}
      {/* Tool reasons go to the dialog box below, not the thought bubble */}
      {phase === 'thinking' && !isTTSPlaying && !currentToolReason && (
        <ThoughtBubble
          text={thoughtBubbleText || 'Thinking...'}
          position="top-left"
          isVisible={true}
        />
      )}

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

      {/* Mini livestream dock - top left corner */}
      {liveStreams.length > 0 && (
        <div className="absolute top-4 left-4 flex gap-2">
          {liveStreams.slice(0, 3).map(stream => (
            <button
              key={stream.streamId}
              onClick={() => onStreamClick?.(stream.streamId)}
              className="relative group w-16 h-12 bg-slate-800/90 hover:bg-slate-700 rounded-lg overflow-hidden border border-slate-600/50 transition-colors"
              title={stream.windowName || stream.appName || 'Live stream'}
            >
              {/* App icon or placeholder */}
              {stream.appIcon ? (
                <img src={stream.appIcon} alt="" className="w-full h-full object-contain p-1" />
              ) : (
                <div className="w-full h-full flex items-center justify-center">
                  <Monitor className="w-5 h-5 text-slate-400" />
                </div>
              )}
              {/* Live indicator */}
              <div className="absolute top-1 right-1 w-2 h-2 bg-red-500 rounded-full animate-pulse" />
              {/* Expand icon on hover */}
              <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                <Maximize2 className="w-4 h-4 text-white" />
              </div>
            </button>
          ))}
          {liveStreams.length > 3 && (
            <div className="w-16 h-12 bg-slate-800/90 rounded-lg border border-slate-600/50 flex items-center justify-center text-slate-400 text-xs">
              +{liveStreams.length - 3}
            </div>
          )}
        </div>
      )}

      {/* User messages - livestream chat style overlay (top left) */}
      {(speakerSegments.length > 0 || voiceTranscription || lastUserMessage) && (
        <div className="absolute top-16 left-4 max-w-[320px] max-h-[200px] overflow-y-auto pointer-events-none animate-in fade-in slide-in-from-left-4 duration-300 space-y-2 scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-transparent">
          {hasMultipleSpeakers(speakerSegments) ? (
            // Multiple speakers detected - show each with User 1, User 2 labels
            speakerSegments.map((segment, index) => {
              const color = getSpeakerColor(segment.speaker);
              return (
                <div
                  key={`${segment.speaker}-${index}`}
                  className={`bg-black/60 backdrop-blur-sm rounded-lg px-3 py-2 border ${color.border}`}
                >
                  <div className="flex items-start gap-2">
                    <span className={`${color.text} font-medium text-xs shrink-0`}>
                      {formatSpeakerLabel(segment.speaker)}:
                    </span>
                    <span className="text-white/90 text-sm leading-snug">{segment.text}</span>
                  </div>
                </div>
              );
            })
          ) : (
            // Single speaker or chat message - just show "User" label
            <div className="bg-black/60 backdrop-blur-sm rounded-lg px-3 py-2 border border-slate-600/30">
              <div className="flex items-start gap-2">
                <span className="text-blue-400 font-medium text-xs shrink-0">User:</span>
                <span className="text-white/90 text-sm leading-snug">
                  {speakerSegments.length > 0
                    ? speakerSegments.map(s => s.text).join(' ')
                    : voiceTranscription || lastUserMessage}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Assistant response + selectable suggestions */}
      {/* Show when: suggestions available, approval actions, or dialog has text */}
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
                          Approve All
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
                        {isApproving ? '...' : 'Approve'}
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
                        {isRejecting ? '...' : 'Reject'}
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
                    {/* Dialog text - smaller height */}
                    <div
                      ref={dialogScrollRef}
                      className="text-white/95 text-sm leading-relaxed h-[80px] overflow-y-auto scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-transparent pointer-events-auto"
                    >
                      {displayDialogText}
                    </div>
                    {/* Typing indicator when processing and queue is empty */}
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

      {/* Voice error display */}
      {voiceError && (
        <div className="absolute bottom-20 left-1/2 transform -translate-x-1/2 max-w-md z-10">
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
  );
});

export default AvatarModeContainer;
