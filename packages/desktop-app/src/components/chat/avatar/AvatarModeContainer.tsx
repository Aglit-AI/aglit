import type { SpeakerSegment } from '@/hooks/useAudioRecorder';
import { executeTool } from '@/hooks/useToolsAPI';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';
import { getAssetPath } from '@/utils/assets';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream, SessionPausedAction } from '@aglit-ai/types';
import { AVATAR_MODELS, getAvatarModel } from '@aglit-ai/types';
import { Maximize2, Monitor } from 'lucide-react';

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
  /** Agent ID for tool execution */
  agentId?: string;
  /** Callback to play TTS audio */
  onPlayTTS?: (audioPath: string) => Promise<void>;
}

export function AvatarModeContainer({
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
  voiceAssistantResponse,
  voiceError,
  agentName = 'Assistant',
  examplePhrases = [],
  showExamplePhrases = false,
  suggestedFollowUps = [],
  onSuggestionSelect,
  pendingToolApproval,
  isAgentModeEnabled: _isAgentModeEnabled = false,
  isApproving = false,
  isRejecting = false,
  onApprovePendingTool,
  onRejectPendingTool,
  onApproveAllTools: _onApproveAllTools,
  onViewApprovalDetails,
  onIntroReady,
  introductionPhrases = [],
  agentId,
  onPlayTTS,
}: AvatarModeContainerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const dialogScrollRef = useRef<HTMLDivElement>(null);
  const { avatarModel, avatarScene } = useProviderSettingsStore();
  const [isLoaded, setIsLoaded] = useState(false);
  const [loadingProgress, setLoadingProgress] = useState(0);
  const [phase, setPhase] = useState<AvatarPhase>('entering');
  const [choicePage, setChoicePage] = useState(0);
  const [introDialogText, setIntroDialogText] = useState<string | null>(null);
  const CHOICES_PER_PAGE = 3;

  const {
    currentEmotion,
    currentAnimation,
    speakingText,
    isSpeaking,
    sceneState,
    toolExecutionState,
    setAnimation,
    setEmotion,
  } = useAvatarController(sessionId);

  // Debug: Track component mount/unmount
  useEffect(() => {
    console.log('🎭 [AvatarModeContainer] Component MOUNTED');
    return () => {
      console.log('🎭 [AvatarModeContainer] Component UNMOUNTED');
    };
  }, []);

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
  const showExampleList = showExamplePhrases && trimmedExamplePhrases.length > 0 && isLoaded && phase !== 'entering';
  const showFollowUpList = trimmedFollowUps.length > 0 && isLoaded && phase !== 'entering';

  // Debug: Log example phrase visibility conditions on mount/change
  useEffect(() => {
    console.log('🎭 [AvatarModeContainer] Example phrases state:', {
      showExamplePhrases,
      rawExamplePhrasesCount: examplePhrases.length,
      trimmedExamplePhrasesCount: trimmedExamplePhrases.length,
      isLoaded,
      phase,
      showExampleList,
    });
  }, [showExamplePhrases, examplePhrases.length, trimmedExamplePhrases.length, isLoaded, phase, showExampleList]);
  const showApprovalActions = Boolean(pendingToolApproval && pendingToolApproval.status === 'pending');
  const approvalActionsDisabled = isApproving || isRejecting;

  // Filter voiceAssistantResponse - only show if it looks like natural text, not JSON
  const filteredVoiceResponse = useMemo(() => {
    if (!voiceAssistantResponse) return null;
    // Don't show raw JSON in dialog
    if (voiceAssistantResponse.trim().startsWith('{') || voiceAssistantResponse.trim().startsWith('[')) {
      return null;
    }
    return voiceAssistantResponse;
  }, [voiceAssistantResponse]);

  // Filter streaming text for thought bubble - extract just thought/reason, not raw JSON
  const thoughtBubbleText = useMemo(() => {
    if (!streamingText) return null;
    const trimmed = streamingText.trim();

    // If it looks like JSON, try to extract useful content
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        // Try to parse and extract reason or text
        const parsed = JSON.parse(trimmed);
        // Check for common patterns in tool use
        if (parsed?.input?.reason) return parsed.input.reason;
        if (parsed?.reason) return parsed.reason;
        if (parsed?.text && typeof parsed.text === 'string') return parsed.text;
        // Don't show raw JSON
        return null;
      } catch {
        // Incomplete JSON - try to extract reason using regex
        const reasonMatch = trimmed.match(/"reason"\s*:\s*"([^"]+)"/);
        if (reasonMatch) return reasonMatch[1];
        return null;
      }
    }

    // It's natural text - show it
    return trimmed;
  }, [streamingText]);

  // Extract tool reason from pending approval if available
  const approvalDialogText = useMemo(() => {
    if (!showApprovalActions || !pendingToolApproval) return null;
    // Try to get reason from tool arguments first
    const reason = pendingToolApproval.tool?.arguments?.reason;
    if (reason && typeof reason === 'string') return reason;
    // Fall back to message if available
    if (pendingToolApproval.message) return pendingToolApproval.message;
    // Fall back to tool name
    const toolName = pendingToolApproval.tool?.displayName || pendingToolApproval.tool?.name;
    if (toolName) return `Requesting to use: ${toolName}`;
    return 'Tool approval pending.';
  }, [showApprovalActions, pendingToolApproval]);

  // Dialog should only show speak tool text, intro phrases, and finalize messages
  // NOT raw streaming text which may contain JSON
  const shouldRenderDialog = Boolean(
    filteredVoiceResponse || speakingText || introDialogText || showApprovalActions
  );
  const dialogText =
    filteredVoiceResponse ||
    speakingText ||
    introDialogText ||
    approvalDialogText ||
    '';

  // Debug: Log dialog state changes
  useEffect(() => {
    console.log('🎭 [AvatarModeContainer] Dialog state:', {
      shouldRenderDialog,
      introDialogText: introDialogText?.substring(0, 30),
      filteredVoiceResponse: filteredVoiceResponse?.substring(0, 30),
      speakingText: speakingText?.substring(0, 30),
      dialogText: dialogText?.substring(0, 30),
      phase,
      isLoaded,
    });
  }, [shouldRenderDialog, introDialogText, filteredVoiceResponse, speakingText, dialogText, phase, isLoaded]);

  // Auto-scroll dialog when content changes
  useEffect(() => {
    if (dialogScrollRef.current) {
      dialogScrollRef.current.scrollTop = dialogScrollRef.current.scrollHeight;
    }
  }, [filteredVoiceResponse, speakingText, introDialogText]);


  // Effective speaking state - either from avatar controller or TTS playback
  const effectivelySpeaking = isSpeaking || isTTSPlaying;

  // Handle phase transitions based on state
  // Skip animation changes when tool execution animation is active (handled by useAvatarController)
  // Also skip during 'entering' phase to let entrance animation complete
  useEffect(() => {
    if (!isLoaded) return;

    // Don't override during entrance animation - let it complete first
    if (phase === 'entering') {
      console.log('🎭 [AvatarModeContainer] Still in entering phase, skipping state-based transition');
      return;
    }

    // Don't override animations when tool execution animation is active
    if (toolExecutionState.isActive) {
      console.log('🎭 [AvatarModeContainer] Tool execution active, skipping phase animation');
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

  // Ref to track if intro has been spoken and entrance started
  const introSpokenRef = useRef(false);
  const entranceStartedRef = useRef(false);

  // Get a random intro phrase
  const getRandomIntroPhrase = useCallback(() => {
    console.log('🎤 [AvatarModeContainer] getRandomIntroPhrase called, phrases:', introductionPhrases);
    const validPhrases = introductionPhrases.filter(p => typeof p === 'string' && p.trim());
    if (validPhrases.length === 0) {
      console.log('🎤 [AvatarModeContainer] No valid intro phrases found');
      return null;
    }
    const phrase = validPhrases[Math.floor(Math.random() * validPhrases.length)]?.trim() || null;
    console.log('🎤 [AvatarModeContainer] Selected intro phrase:', phrase);
    return phrase;
  }, [introductionPhrases]);

  // Speak intro phrase using the speak tool (p1_system with action: speak)
  // This allows the speak tool to handle caching and proper TTS flow
  const speakIntroPhrase = useCallback(
    async (phrase: string) => {
      console.log('🎤 [AvatarModeContainer] Speaking intro phrase via speak tool:', phrase);

      // Set dialog text - it will persist until replaced by other content
      setIntroDialogText(phrase);

      if (!agentId) {
        console.warn('🎤 [AvatarModeContainer] Cannot speak - missing agentId');
        return;
      }

      try {
        // Use the speak tool with use_cached option for intro phrases
        // generate_audio_only=true so we get the audio path back without playing locally
        const result = await executeTool({
          toolName: 'p1_system',
          args: {
            action: 'speak',
            text: phrase,
            use_cached: true, // Check for pre-generated cached audio first
            generate_audio_only: true, // Don't play on backend, just return audio path
          },
          reason: 'UI: Avatar intro phrase',
          agentId,
        });

        console.log('🎤 [AvatarModeContainer] Speak tool result:', result);

        if (!result.success) {
          console.warn('🎤 [AvatarModeContainer] Speak tool failed:', result.error);
          return;
        }

        // Play the audio via frontend TTS system for lip sync
        const audioPath = result.data?.audioPath;
        if (audioPath && onPlayTTS) {
          console.log('🎤 [AvatarModeContainer] Playing audio for lip sync:', audioPath);
          void onPlayTTS(audioPath);
        } else {
          console.warn('🎤 [AvatarModeContainer] No audio path in result or no onPlayTTS');
        }
      } catch (error) {
        console.error('🎤 [AvatarModeContainer] Failed to execute speak tool:', error);
      }
    },
    [agentId, onPlayTTS]
  );

  // Entrance animation when avatar loads: greeting wave + speak → idle
  // Uses refs to prevent duplicate executions from dependency changes
  useEffect(() => {
    console.log('🎭 [AvatarModeContainer] Entrance effect check:', {
      isLoaded,
      phase,
      entranceStarted: entranceStartedRef.current,
      introSpoken: introSpokenRef.current,
    });

    // Only run once when avatar first loads
    if (isLoaded && phase === 'entering' && !entranceStartedRef.current) {
      entranceStartedRef.current = true;
      console.log('🎭 [AvatarModeContainer] ✅ Avatar loaded, starting greeting wave animation');

      // Start greeting wave animation immediately
      setAnimation('greeting');
      console.log('🎭 [AvatarModeContainer] Called setAnimation("greeting")');

      // Speak intro phrase once avatar is loaded
      if (!introSpokenRef.current) {
        introSpokenRef.current = true;
        const phrase = getRandomIntroPhrase();
        console.log('🎭 [AvatarModeContainer] Intro phrase:', phrase);
        if (phrase) {
          speakIntroPhrase(phrase);
        } else {
          console.warn('🎭 [AvatarModeContainer] No intro phrase available!');
        }
      }

      // Transition to idle after greeting completes (4 seconds to allow full animation)
      const idleTimer = setTimeout(() => {
        console.log('🎭 [AvatarModeContainer] Greeting complete, transitioning to idle');
        setAnimation('idle');
        setPhase('listening');
        // Signal that avatar is ready
        onIntroReady?.();
      }, 4000); // Greeting for 4 seconds (increased from 3)

      return () => {
        clearTimeout(idleTimer);
      };
    }
  }, [isLoaded, phase, setAnimation, onIntroReady, getRandomIntroPhrase, speakIntroPhrase]);

  // Use the animation from the controller directly - it's set by setAnimation() calls
  // This includes entrance animations (walking, greeting), tool execution animations, and phase-based animations
  const resolvedAnimation = currentAnimation;

  // Get the VRM model path - use getAssetPath for correct scoping in remote mode
  const modelInfo = getAvatarModel(avatarModel);
  const rawPath = modelInfo?.path ?? AVATAR_MODELS[0].path;
  // Remove leading slash for getAssetPath (e.g., '/models/aglit.vrm' -> 'models/aglit.vrm')
  const modelPath = getAssetPath(rawPath.startsWith('/') ? rawPath.slice(1) : rawPath);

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
        onLoad={() => setIsLoaded(true)}
        onProgress={setLoadingProgress}
      />

      {/* Thought Bubble for streaming text during thinking phase - shows thought/reason only */}
      {(phase === 'thinking' || thoughtBubbleText) && (
        <ThoughtBubble
          text={thoughtBubbleText || 'Thinking...'}
          position="above-head-left"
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
      {(showExampleList ||
        showFollowUpList ||
        showApprovalActions ||
        voiceAssistantResponse ||
        streamingText ||
        speakingText ||
        introDialogText) && (
        <div className="absolute bottom-0 left-0 right-0 pointer-events-none animate-in fade-in slide-in-from-bottom-4 duration-300">
          {/* Game-style choices panel - right side, above dialog */}
          {(showApprovalActions || showExampleList || showFollowUpList) && (
            <div className="mx-2 mb-2 flex justify-end">
              <div className="pointer-events-auto flex flex-col gap-1.5 w-56 shrink-0">
                {showApprovalActions && (
                  <>
                    <button
                      type="button"
                      onClick={() => onApprovePendingTool?.()}
                      disabled={approvalActionsDisabled}
                      className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
                      style={{ background: 'linear-gradient(135deg, #22c55e, #10b981)' }}
                    >
                      <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-2 text-center text-sm font-semibold text-emerald-300">
                        {isApproving ? '...' : '▶ Approve'}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onRejectPendingTool?.()}
                      disabled={approvalActionsDisabled}
                      className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100"
                      style={{ background: 'linear-gradient(135deg, #ef4444, #dc2626)' }}
                    >
                      <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-2 text-center text-sm font-semibold text-rose-300">
                        {isRejecting ? '...' : '✕ Reject'}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => onViewApprovalDetails?.()}
                      className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform"
                      style={{ background: 'linear-gradient(135deg, #64748b, #475569)' }}
                    >
                      <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-2 text-center text-sm font-semibold text-slate-300">
                        ℹ Details
                      </div>
                    </button>
                  </>
                )}
                {showExampleList && (() => {
                  const startIdx = choicePage * CHOICES_PER_PAGE;
                  const pageItems = trimmedExamplePhrases.slice(startIdx, startIdx + CHOICES_PER_PAGE);
                  const totalPages = Math.ceil(trimmedExamplePhrases.length / CHOICES_PER_PAGE);
                  const hasMultiplePages = totalPages > 1;
                  return (
                    <>
                      {pageItems.map((phrase, index) => (
                        <button
                          key={phrase}
                          type="button"
                          onClick={() => onSuggestionSelect?.(phrase)}
                          className="relative w-full rounded-lg p-[2px] hover:scale-[1.02] active:scale-[0.98] transition-transform"
                          style={{ background: 'linear-gradient(135deg, #8b5cf6, #a855f7)' }}
                          title={phrase}
                        >
                          <div className="bg-slate-900/90 backdrop-blur-sm rounded-md px-4 py-2 text-left text-sm font-medium text-purple-200 truncate">
                            {startIdx + index + 1}. {phrase}
                          </div>
                        </button>
                      ))}
                      {hasMultiplePages && (
                        <div className="flex justify-between items-center mt-1">
                          <button
                            type="button"
                            onClick={() => setChoicePage(p => Math.max(0, p - 1))}
                            disabled={choicePage === 0}
                            className="px-3 py-1 rounded-md bg-slate-700/80 text-slate-300 text-sm disabled:opacity-30 disabled:cursor-not-allowed hover:bg-slate-600/80 transition-colors"
                          >
                            ◀
                          </button>
                          <span className="text-slate-400 text-xs">
                            {choicePage + 1} / {totalPages}
                          </span>
                          <button
                            type="button"
                            onClick={() => setChoicePage(p => Math.min(totalPages - 1, p + 1))}
                            disabled={choicePage >= totalPages - 1}
                            className="px-3 py-1 rounded-md bg-slate-700/80 text-slate-300 text-sm disabled:opacity-30 disabled:cursor-not-allowed hover:bg-slate-600/80 transition-colors"
                          >
                            ▶
                          </button>
                        </div>
                      )}
                    </>
                  );
                })()}
                {showFollowUpList && (() => {
                  const startIdx = choicePage * CHOICES_PER_PAGE;
                  const pageItems = trimmedFollowUps.slice(startIdx, startIdx + CHOICES_PER_PAGE);
                  const totalPages = Math.ceil(trimmedFollowUps.length / CHOICES_PER_PAGE);
                  const hasMultiplePages = totalPages > 1;
                  return (
                    <>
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
                      {hasMultiplePages && (
                        <div className="flex justify-between items-center mt-1">
                          <button
                            type="button"
                            onClick={() => setChoicePage(p => Math.max(0, p - 1))}
                            disabled={choicePage === 0}
                            className="px-3 py-1 rounded-md bg-slate-700/80 text-slate-300 text-sm disabled:opacity-30 disabled:cursor-not-allowed hover:bg-slate-600/80 transition-colors"
                          >
                            ◀
                          </button>
                          <span className="text-slate-400 text-xs">
                            {choicePage + 1} / {totalPages}
                          </span>
                          <button
                            type="button"
                            onClick={() => setChoicePage(p => Math.min(totalPages - 1, p + 1))}
                            disabled={choicePage >= totalPages - 1}
                            className="px-3 py-1 rounded-md bg-slate-700/80 text-slate-300 text-sm disabled:opacity-30 disabled:cursor-not-allowed hover:bg-slate-600/80 transition-colors"
                          >
                            ▶
                          </button>
                        </div>
                      )}
                    </>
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
                      {dialogText}
                    </div>
                    {/* Typing indicator when processing */}
                    {isProcessing && !voiceAssistantResponse && !speakingText && (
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
}

export default AvatarModeContainer;
