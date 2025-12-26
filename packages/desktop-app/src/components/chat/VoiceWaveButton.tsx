import React, { useMemo } from 'react';

import { Loader2 } from 'lucide-react';

type RecordingState = 'idle' | 'recording' | 'processing' | 'error';

interface VoiceWaveButtonProps {
  onClick: () => void;
  disabled?: boolean;
  recordingState: RecordingState;
  audioLevel: number; // 0-1 normalized audio level
  size?: number;
  className?: string;
}

/**
 * Voice input button with animated waveform visualization
 * Similar to OpenAI/Grok voice interaction buttons
 */
export function VoiceWaveButton({
  onClick,
  disabled = false,
  recordingState,
  audioLevel,
  size = 32,
  className = '',
}: VoiceWaveButtonProps) {
  const isRecording = recordingState === 'recording';
  const isProcessing = recordingState === 'processing';
  const isIdle = recordingState === 'idle';

  // Generate bar heights based on audio level with some randomization for visual interest
  const barHeights = useMemo(() => {
    if (!isRecording) {
      return [0.3, 0.3, 0.3, 0.3, 0.3];
    }
    // Create varied heights based on audio level
    const baseLevel = Math.max(0.2, audioLevel);
    return [
      baseLevel * (0.5 + Math.random() * 0.5),
      baseLevel * (0.7 + Math.random() * 0.3),
      baseLevel * (0.8 + Math.random() * 0.2),
      baseLevel * (0.7 + Math.random() * 0.3),
      baseLevel * (0.5 + Math.random() * 0.5),
    ];
  }, [isRecording, audioLevel]);

  const buttonSize = size;
  const barWidth = size * 0.08;
  const barGap = size * 0.06;
  const maxBarHeight = size * 0.5;
  const minBarHeight = size * 0.15;

  return (
    <button
      onClick={onClick}
      disabled={disabled || isProcessing}
      className={`
        relative inline-flex items-center justify-center rounded-full
        transition-all duration-200 ease-out
        disabled:opacity-50 disabled:cursor-not-allowed
        focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-slate-900
        ${
          isRecording
            ? 'bg-gradient-to-br from-red-500 to-red-600 shadow-lg shadow-red-500/30 focus:ring-red-500'
            : isProcessing
              ? 'bg-slate-700 focus:ring-slate-500'
              : 'bg-slate-800/80 hover:bg-slate-700 border border-slate-600/60 focus:ring-slate-500'
        }
        ${className}
      `}
      style={{ width: buttonSize, height: buttonSize }}
      type="button"
      aria-label={
        isRecording ? 'Stop recording' : isProcessing ? 'Processing...' : 'Start voice input'
      }
      title={isRecording ? 'Stop recording' : isProcessing ? 'Processing...' : 'Start voice input'}
    >
      {/* Outer glow ring when recording */}
      {isRecording && (
        <div
          className="absolute inset-0 rounded-full animate-ping opacity-30"
          style={{
            background: 'radial-gradient(circle, rgba(239,68,68,0.4) 0%, transparent 70%)',
          }}
        />
      )}

      {/* Processing spinner */}
      {isProcessing && <Loader2 className="animate-spin text-slate-300" size={size * 0.5} />}

      {/* Waveform bars */}
      {!isProcessing && (
        <div className="flex items-center justify-center gap-[2px]" style={{ gap: barGap }}>
          {barHeights.map((height, index) => (
            <div
              key={index}
              className={`rounded-full transition-all ${isRecording ? 'bg-white' : 'bg-slate-400'}`}
              style={{
                width: barWidth,
                height: isIdle
                  ? minBarHeight
                  : Math.max(minBarHeight, Math.min(maxBarHeight, height * maxBarHeight)),
                transition: isRecording ? 'height 50ms ease-out' : 'height 200ms ease-out',
              }}
            />
          ))}
        </div>
      )}

      {/* Subtle inner shadow for depth */}
      <div
        className="absolute inset-0 rounded-full pointer-events-none"
        style={{
          boxShadow: isRecording
            ? 'inset 0 2px 4px rgba(0,0,0,0.2)'
            : 'inset 0 1px 2px rgba(0,0,0,0.1)',
        }}
      />
    </button>
  );
}

export default VoiceWaveButton;
