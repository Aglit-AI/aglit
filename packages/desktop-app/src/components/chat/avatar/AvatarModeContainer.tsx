import { useProviderSettingsStore } from '@/stores/providerSettingsStore';

import { useEffect, useRef, useState } from 'react';

import type { LiveStream } from '@aglit-ai/types';
import { AVATAR_MODELS, getAvatarModel } from '@aglit-ai/types';
import { Maximize2, Monitor } from 'lucide-react';

import { ThoughtBubble } from './ThoughtBubble';
import { VRMAvatar } from './VRMAvatar';
import { useAvatarController } from './useAvatarController';

type AvatarPhase = 'entering' | 'listening' | 'thinking' | 'speaking' | 'idle';

interface AvatarModeContainerProps {
  sessionId: string;
  streamingText?: string;
  onExitAvatarMode?: () => void;
  audioLevel?: number;
  isRecording?: boolean;
  isProcessing?: boolean;
  liveStreams?: LiveStream[];
  onStreamClick?: (streamId: string) => void;
}

export function AvatarModeContainer({
  sessionId,
  streamingText,
  onExitAvatarMode,
  audioLevel = 0,
  isRecording = false,
  isProcessing = false,
  liveStreams = [],
  onStreamClick,
}: AvatarModeContainerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const { avatarModel } = useProviderSettingsStore();
  const [isLoaded, setIsLoaded] = useState(false);
  const [phase, setPhase] = useState<AvatarPhase>('entering');

  const { currentEmotion, speakingText, isSpeaking, setAnimation, setEmotion } =
    useAvatarController(sessionId);

  // Handle phase transitions based on state
  useEffect(() => {
    if (!isLoaded) return;

    if (isSpeaking) {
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
  }, [isLoaded, isRecording, isProcessing, streamingText, isSpeaking, setAnimation, setEmotion]);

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

  // Get the VRM model path
  const modelInfo = getAvatarModel(avatarModel);
  const modelPath = modelInfo?.path ?? AVATAR_MODELS[0].path;

  return (
    <div
      ref={containerRef}
      className="relative w-full h-full min-h-[400px] bg-gradient-to-b from-slate-800 to-slate-900 rounded-lg overflow-hidden"
      style={{ flex: '1 1 auto' }}
    >
      {/* VRM Avatar Canvas */}
      <VRMAvatar
        modelPath={modelPath}
        emotion={currentEmotion}
        animation={currentAnimation}
        isSpeaking={isSpeaking}
        audioLevel={audioLevel}
        onLoad={() => setIsLoaded(true)}
      />

      {/* Thought Bubble for streaming text during thinking phase */}
      {(phase === 'thinking' || streamingText) && (
        <ThoughtBubble
          text={streamingText || 'Thinking...'}
          position="top-right"
          isVisible={true}
        />
      )}

      {/* Speaking indicator */}
      {isSpeaking && speakingText && (
        <div className="absolute bottom-20 left-1/2 transform -translate-x-1/2 max-w-md">
          <div className="bg-white/90 text-slate-800 px-4 py-2 rounded-full text-sm shadow-lg">
            {speakingText.substring(0, 100)}
            {speakingText.length > 100 ? '...' : ''}
          </div>
        </div>
      )}

      {/* Processing indicator */}
      {isProcessing && (
        <div className="absolute bottom-4 left-1/2 transform -translate-x-1/2">
          <div className="flex items-center gap-2 bg-blue-500/20 text-blue-400 px-3 py-1.5 rounded-full text-sm">
            <div className="w-4 h-4 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" />
            Processing...
          </div>
        </div>
      )}

      {/* Loading indicator */}
      {!isLoaded && (
        <div className="absolute inset-0 flex items-center justify-center bg-slate-900/80">
          <div className="flex flex-col items-center gap-3">
            <div className="w-8 h-8 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
            <span className="text-slate-400 text-sm">Loading avatar...</span>
          </div>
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
    </div>
  );
}

export default AvatarModeContainer;
