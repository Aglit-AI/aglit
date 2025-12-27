import type { SpeakerSegment } from '@/hooks/useAudioRecorder';
import { useProviderSettingsStore } from '@/stores/providerSettingsStore';
import { getAssetPath } from '@/utils/assets';

import { useEffect, useMemo, useRef, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';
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
}

export function AvatarModeContainer({
  sessionId,
  streamingText,
  onExitAvatarMode,
  audioLevel = 0,
  isRecording = false,
  isProcessing = false,
  isTTSPlaying = false,
  liveStreams = [],
  onStreamClick,
  voiceTranscription,
  speakerSegments = [],
  voiceAssistantResponse,
  voiceError,
  agentName = 'Assistant',
  examplePhrases = [],
  showExamplePhrases = false,
  suggestedFollowUps = [],
  onSuggestionSelect,
}: AvatarModeContainerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const dialogScrollRef = useRef<HTMLDivElement>(null);
  const { avatarModel, avatarScene } = useProviderSettingsStore();
  const [isLoaded, setIsLoaded] = useState(false);
  const [loadingProgress, setLoadingProgress] = useState(0);
  const [phase, setPhase] = useState<AvatarPhase>('entering');

  const { currentEmotion, speakingText, isSpeaking, sceneState, setAnimation, setEmotion } =
    useAvatarController(sessionId);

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
  const showExampleList = showExamplePhrases && trimmedExamplePhrases.length > 0;
  const showFollowUpList = trimmedFollowUps.length > 0;

  // Auto-scroll dialog when content changes
  useEffect(() => {
    if (dialogScrollRef.current) {
      dialogScrollRef.current.scrollTop = dialogScrollRef.current.scrollHeight;
    }
  }, [voiceAssistantResponse, speakingText, streamingText]);

  // Effective speaking state - either from avatar controller or TTS playback
  const effectivelySpeaking = isSpeaking || isTTSPlaying;

  // Handle phase transitions based on state
  useEffect(() => {
    if (!isLoaded) return;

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
    isRecording,
    isProcessing,
    streamingText,
    effectivelySpeaking,
    setAnimation,
    setEmotion,
  ]);

  // Entrance animation when avatar loads
  useEffect(() => {
    if (isLoaded && phase === 'entering') {
      // Play walk animation briefly, then transition to listening
      setAnimation('walk');
      const timer = setTimeout(() => {
        setAnimation('listening');
        setPhase('listening');
      }, 1500); // Walk for 1.5 seconds
      return () => clearTimeout(timer);
    }
  }, [isLoaded, phase, setAnimation]);

  // Determine current animation based on phase
  const currentAnimation =
    phase === 'entering'
      ? 'walk'
      : phase === 'listening'
        ? 'listening'
        : phase === 'thinking'
          ? 'thinking'
          : 'idle';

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
        animation={currentAnimation}
        isSpeaking={effectivelySpeaking}
        audioLevel={audioLevel}
        sceneState={sceneState}
        sceneId={avatarScene}
        onLoad={() => setIsLoaded(true)}
        onProgress={setLoadingProgress}
      />

      {/* Thought Bubble for streaming text during thinking phase - to the left of avatar's head */}
      {(phase === 'thinking' || streamingText) && (
        <ThoughtBubble
          text={streamingText || 'Thinking...'}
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

      {/* Exit button */}
      {onExitAvatarMode && (
        <button
          onClick={onExitAvatarMode}
          className="absolute top-4 right-4 p-2 bg-slate-700/80 hover:bg-slate-600 rounded-lg text-slate-300 hover:text-white transition-colors"
          title="Exit avatar mode"
        >
          <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        </button>
      )}

      {/* Speaker messages - livestream chat style overlay (top right) */}
      {(speakerSegments.length > 0 || voiceTranscription) && (
        <div className="absolute top-16 right-4 max-w-[320px] max-h-[200px] overflow-y-auto pointer-events-none animate-in fade-in slide-in-from-right-4 duration-300 space-y-2 scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-transparent">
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
            // Single speaker - just show "User" label
            <div className="bg-black/60 backdrop-blur-sm rounded-lg px-3 py-2 border border-slate-600/30">
              <div className="flex items-start gap-2">
                <span className="text-blue-400 font-medium text-xs shrink-0">User:</span>
                <span className="text-white/90 text-sm leading-snug">
                  {speakerSegments.length > 0
                    ? speakerSegments.map(s => s.text).join(' ')
                    : voiceTranscription}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Assistant response + selectable suggestions */}
      {(showExampleList ||
        showFollowUpList ||
        voiceAssistantResponse ||
        streamingText ||
        speakingText) && (
        <div className="absolute bottom-0 left-0 right-0 pointer-events-none animate-in fade-in slide-in-from-bottom-4 duration-300">
          <div className="mx-2 mb-2 flex flex-col gap-2">
            {(voiceAssistantResponse || streamingText || speakingText) && (
              <div className="pointer-events-none">
                {/* Outer frame border */}
                <div
                  className="relative rounded-lg p-[2px]"
                  style={{
                    background: 'linear-gradient(135deg, #3b82f6, #1e40af, #3b82f6)',
                  }}
                >
                  {/* Inner dialog box */}
                  <div className="bg-slate-900/95 backdrop-blur-sm rounded-md px-5 py-4">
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
                    <div className="flex items-end gap-4 pt-1">
                      {/* Dialog text - scrollable with max height */}
                      <div
                        ref={dialogScrollRef}
                        className="flex-1 text-white/95 text-sm leading-relaxed max-h-[150px] overflow-y-auto scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-transparent pointer-events-auto"
                      >
                        {voiceAssistantResponse || speakingText || streamingText}
                      </div>
                      {(showExampleList || showFollowUpList) && (
                        <div className="pointer-events-auto w-44 self-end">
                          {showExampleList && (
                            <div className="space-y-1.5">
                              <span className="text-[10px] uppercase tracking-wide text-slate-300/80">
                                Example phrases
                              </span>
                              <div className="max-h-[72px] overflow-y-auto pr-1 scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-transparent space-y-1.5">
                                {trimmedExamplePhrases.map(phrase => (
                                  <button
                                    key={phrase}
                                    type="button"
                                    onClick={() => onSuggestionSelect?.(phrase)}
                                    className="w-full rounded-md border border-slate-600/60 bg-slate-900/80 px-2.5 py-1.5 text-left text-[11px] font-medium text-slate-100 hover:border-slate-400/80 hover:bg-slate-800/80 truncate whitespace-nowrap"
                                    title={phrase}
                                  >
                                    {phrase}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                          {showFollowUpList && (
                            <div className={`${showExampleList ? 'mt-2' : ''} space-y-1.5`}>
                              <span className="text-[10px] uppercase tracking-wide text-slate-300/80">
                                Suggested follow-ups
                              </span>
                              <div className="max-h-[72px] overflow-y-auto pr-1 scrollbar-thin scrollbar-thumb-slate-600 scrollbar-track-transparent space-y-1.5">
                                {trimmedFollowUps.map((phrase, index) => (
                                  <button
                                    key={`${phrase}-${index}`}
                                    type="button"
                                    onClick={() => onSuggestionSelect?.(phrase)}
                                    className="w-full rounded-md border border-slate-600/60 bg-slate-900/80 px-2.5 py-1.5 text-left text-[11px] font-medium text-slate-100 hover:border-slate-400/80 hover:bg-slate-800/80 truncate whitespace-nowrap"
                                    title={phrase}
                                  >
                                    {phrase}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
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
