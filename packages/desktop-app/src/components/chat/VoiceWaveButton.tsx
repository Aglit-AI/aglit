import { useEffect, useRef, useState } from 'react';

import { Loader2 } from 'lucide-react';

type RecordingState = 'idle' | 'starting' | 'connecting' | 'recording' | 'processing' | 'error';

interface VoiceWaveButtonProps {
  onClick: () => void;
  disabled?: boolean;
  recordingState: RecordingState;
  audioLevel: number; // 0-1 normalized audio level
  size?: number;
  className?: string;
}

// Base height multipliers for each bar (creates waveform shape - middle taller)
const BASE_MULTIPLIERS = [0.4, 0.7, 1.0, 0.7, 0.4];

// Phase offsets for each bar (creates wave-like motion)
const PHASE_OFFSETS = [0, 0.5, 1.0, 1.5, 2.0];

// localStorage key for persisting device selection
const STORAGE_KEY = 'aglit-preferred-audio-input';

/**
 * Get the stored preferred audio device ID
 */
export function getStoredAudioDevice(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Store the preferred audio device ID
 */
export function storeAudioDevice(deviceId: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, deviceId);
  } catch {
    // Ignore storage errors
  }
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
  const isConnecting = recordingState === 'connecting' || recordingState === 'starting';
  const isProcessing = recordingState === 'processing';
  const isIdle = recordingState === 'idle';
  // Show active (red) state when recording OR connecting
  const isActive = isRecording || isConnecting;

  // Animation state for smooth wave motion
  const [barHeights, setBarHeights] = useState<number[]>([0.3, 0.5, 0.6, 0.5, 0.3]);
  const animationRef = useRef<number>(0);
  const timeRef = useRef<number>(0);
  const audioLevelRef = useRef<number>(audioLevel);

  // Keep ref updated with latest audio level
  useEffect(() => {
    audioLevelRef.current = audioLevel;
  }, [audioLevel]);

  // Animate bars when recording or connecting
  useEffect(() => {
    if (!isActive) {
      cancelAnimationFrame(animationRef.current);
      // Reset to idle waveform shape
      setBarHeights(BASE_MULTIPLIERS.map(m => m * 0.5));
      return;
    }

    const animate = () => {
      timeRef.current += 0.08;
      const time = timeRef.current;

      // Read latest audio level from ref (not stale closure)
      const currentLevel = audioLevelRef.current;
      // Amplify audio level for more visible reaction
      const amplifiedLevel = Math.min(1, currentLevel * 2.5);
      const smoothLevel = Math.max(0.25, amplifiedLevel);

      const newHeights = BASE_MULTIPLIERS.map((baseMultiplier, index) => {
        // Create smooth wave motion with phase offset per bar
        const waveOffset = Math.sin(time * 4 + PHASE_OFFSETS[index]) * 0.2;
        // Audio reactive component - all bars react, not just middle
        const audioComponent = smoothLevel * (0.4 + baseMultiplier * 0.6);
        // Add some randomness for natural feel
        const jitter = (Math.random() - 0.5) * 0.05 * smoothLevel;
        // Combine: base height + wave motion + audio reactivity + jitter
        return Math.max(0.15, Math.min(1.0, audioComponent + waveOffset + jitter));
      });

      setBarHeights(newHeights);
      animationRef.current = requestAnimationFrame(animate);
    };

    animationRef.current = requestAnimationFrame(animate);

    return () => cancelAnimationFrame(animationRef.current);
  }, [isActive]);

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
          isActive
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
        isActive ? 'Stop recording' : isProcessing ? 'Processing...' : 'Start voice input'
      }
      title={isActive ? 'Stop recording' : isProcessing ? 'Processing...' : 'Start voice input'}
    >
      {/* Outer glow ring when recording or connecting */}
      {isActive && (
        <div
          className="absolute inset-0 rounded-full animate-ping opacity-30"
          style={{
            background: 'radial-gradient(circle, rgba(239,68,68,0.4) 0%, transparent 70%)',
          }}
        />
      )}

      {/* Processing spinner */}
      {isProcessing && <Loader2 className="animate-spin text-slate-300" size={size * 0.5} />}

      {/* Connecting spinner (inside red button) */}
      {isConnecting && !isProcessing && (
        <Loader2 className="animate-spin text-white/80" size={size * 0.4} />
      )}

      {/* Waveform bars */}
      {!isProcessing && !isConnecting && (
        <div className="flex items-center justify-center gap-[2px]" style={{ gap: barGap }}>
          {barHeights.map((height, index) => {
            // Always use varied heights - in idle, use base multipliers for waveform shape
            const idleHeight = BASE_MULTIPLIERS[index] * minBarHeight * 1.5;
            const activeHeight = Math.max(
              minBarHeight,
              Math.min(maxBarHeight, height * maxBarHeight)
            );

            return (
              <div
                key={index}
                className={`rounded-full ${isActive ? 'bg-white' : 'bg-slate-400'}`}
                style={{
                  width: barWidth,
                  height: isIdle ? idleHeight : activeHeight,
                  transition: isActive ? 'height 50ms ease-out' : 'height 200ms ease-out',
                }}
              />
            );
          })}
        </div>
      )}

      {/* Subtle inner shadow for depth */}
      <div
        className="absolute inset-0 rounded-full pointer-events-none"
        style={{
          boxShadow: isActive
            ? 'inset 0 2px 4px rgba(0,0,0,0.2)'
            : 'inset 0 1px 2px rgba(0,0,0,0.1)',
        }}
      />
    </button>
  );
}

export default VoiceWaveButton;
