import { useCallback, useEffect, useRef, useState } from 'react';

import { Loader2 } from 'lucide-react';

type RecordingState = 'idle' | 'starting' | 'connecting' | 'recording' | 'processing' | 'error';

interface VoiceWaveButtonProps {
  onClick: () => void;
  disabled?: boolean;
  recordingState: RecordingState;
  audioLevel: number; // 0-1 normalized audio level
  size?: number;
  label?: string;
  /** Keep the label accessible while rendering only the waveform icon. */
  iconOnly?: boolean;
  /** When supplied, active styling reflects confirmed microphone capture only. */
  captureConfirmed?: boolean;
  className?: string;
  /** When true, button stays in active (red) state even if not recording - for voice mode mute */
  isVoiceMode?: boolean;
}

// Base height multipliers for each bar (creates waveform shape - middle taller)
const BASE_MULTIPLIERS = [0.4, 0.7, 1.0, 0.7, 0.4];

// Phase offsets for each bar (creates wave-like motion)
const PHASE_OFFSETS = [0, 0.5, 1.0, 1.5, 2.0];

// localStorage keys for persisting device selection
const INPUT_STORAGE_KEY = 'aglit-preferred-audio-input';
const OUTPUT_STORAGE_KEY = 'aglit-preferred-audio-output';

/**
 * Get the stored preferred audio device ID
 */
export function getStoredAudioDevice(): string | null {
  try {
    return localStorage.getItem(INPUT_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Store the preferred audio device ID
 */
export function storeAudioDevice(deviceId: string): void {
  try {
    localStorage.setItem(INPUT_STORAGE_KEY, deviceId);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Get the stored preferred audio output device ID
 */
export function getStoredAudioOutputDevice(): string | null {
  try {
    return localStorage.getItem(OUTPUT_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Store the preferred audio output device ID
 */
export function storeAudioOutputDevice(deviceId: string): void {
  try {
    localStorage.setItem(OUTPUT_STORAGE_KEY, deviceId);
  } catch {
    // Ignore storage errors
  }
}

/**
 * Voice input button with animated waveform visualization
 * Similar to OpenAI/Grok voice interaction buttons
 */
// Threshold for detecting meaningful audio input
const AUDIO_DETECTION_THRESHOLD = 0.08;

export function VoiceWaveButton({
  onClick,
  disabled = false,
  recordingState,
  audioLevel,
  size = 32,
  label,
  iconOnly = false,
  captureConfirmed,
  className = '',
  isVoiceMode = false,
}: VoiceWaveButtonProps) {
  const isRecording = recordingState === 'recording';
  const isConnecting = recordingState === 'connecting' || recordingState === 'starting';
  const isProcessing = recordingState === 'processing';
  const isIdle = recordingState === 'idle';
  // Explicit capture confirmation keeps startup neutral; other callers retain their active mode.
  const isActive = captureConfirmed ?? (isRecording || isConnecting || isVoiceMode);
  // Detect when user is actually speaking (audio above threshold)
  const isDetectingAudio = isRecording && audioLevel > AUDIO_DETECTION_THRESHOLD;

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
      // Amplify audio level MORE aggressively for better visibility (4x instead of 2.5x)
      const amplifiedLevel = Math.min(1, currentLevel * 4);
      // Use lower minimum so silence is more distinguishable from speech
      const smoothLevel = Math.max(0.15, amplifiedLevel);

      const newHeights = BASE_MULTIPLIERS.map((baseMultiplier, index) => {
        // Create smooth wave motion with phase offset per bar
        const waveOffset = Math.sin(time * 4 + PHASE_OFFSETS[index]) * 0.15;
        // Audio reactive component - stronger reaction to audio (0.5 base + 0.5 audio-driven)
        const audioComponent = smoothLevel * (0.3 + baseMultiplier * 0.7);
        // Add more randomness when audio is detected for lively feel
        const jitterScale = currentLevel > AUDIO_DETECTION_THRESHOLD ? 0.12 : 0.04;
        const jitter = (Math.random() - 0.5) * jitterScale * smoothLevel;
        // Combine: base height + wave motion + audio reactivity + jitter
        return Math.max(0.1, Math.min(1.0, audioComponent + waveOffset + jitter));
      });

      setBarHeights(newHeights);
      animationRef.current = requestAnimationFrame(animate);
    };

    animationRef.current = requestAnimationFrame(animate);

    return () => cancelAnimationFrame(animationRef.current);
  }, [isActive]);

  const buttonSize = size;
  const hasLabel = !iconOnly && typeof label === 'string' && label.trim().length > 0;
  const barWidth = size * 0.08;
  const barGap = size * 0.06;
  const maxBarHeight = size * 0.5;
  const minBarHeight = size * 0.15;
  const waveformWidth = size * 0.72;

  // Determine button color based on state:
  // - Red: recording/active (always red, regardless of audio detection)
  // - Blue primary: compact idle microphone
  // - Dark: labeled idle "Speak" action or processing
  const getButtonClasses = () => {
    if (isActive) {
      // Red when active (recording/listening) - stays red regardless of audio level
      return 'bg-gradient-to-br from-red-500 to-red-600 shadow-lg shadow-red-500/30 focus:ring-red-500';
    }
    if (isProcessing) {
      return 'bg-slate-700 focus:ring-slate-500';
    }
    if (hasLabel) {
      return 'border border-white/10 bg-[linear-gradient(135deg,#0b0b0d_0%,#242429_52%,#050506_100%)] text-white shadow-[0_14px_30px_-18px_rgba(0,0,0,0.88),inset_0_1px_0_rgba(255,255,255,0.16)] hover:from-neutral-900 hover:to-black focus:ring-neutral-800';
    }
    // Idle state
    return 'bg-blue-600 hover:bg-blue-500 border border-blue-500 text-white shadow-sm focus:ring-blue-500';
  };

  // Glow color - always red when active
  const getGlowColor = () => {
    return 'rgba(239,68,68,0.4)'; // red
  };

  const handleClick = useCallback(() => {
    console.log(
      '[VoiceWaveButton] click',
      JSON.stringify({
        disabled,
        recordingState,
        isVoiceMode,
        isActive,
      })
    );
    onClick();
  }, [disabled, recordingState, isVoiceMode, isActive, onClick]);

  return (
    <button
      data-icon-only={iconOnly ? 'true' : undefined}
      onClick={handleClick}
      disabled={disabled}
      className={`
        relative inline-flex items-center justify-center rounded-full
        ${hasLabel ? 'gap-2 px-3' : ''}
        transition-all duration-150 ease-out
        disabled:opacity-50 disabled:cursor-not-allowed
        focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-offset-slate-900
        ${getButtonClasses()}
        ${className}
      `}
      style={
        hasLabel
          ? { minWidth: Math.max(84, size * 2.55), height: buttonSize }
          : { width: buttonSize, height: buttonSize }
      }
      type="button"
      aria-label={
        label ||
        (isActive ? 'Switch to text mode' : isProcessing ? 'Processing...' : 'Switch to voice mode')
      }
      title={
        label ||
        (isActive ? 'Switch to text mode' : isProcessing ? 'Processing...' : 'Switch to voice mode')
      }
    >
      {/* Outer glow ring when recording or connecting */}
      {isActive && (
        <div
          className={`absolute inset-0 rounded-full opacity-40 ${isDetectingAudio ? '' : 'animate-ping'}`}
          style={{
            background: `radial-gradient(circle, ${getGlowColor()} 0%, transparent 70%)`,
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
        <div
          className="flex shrink-0 items-center justify-center gap-[2px]"
          style={{ gap: barGap, width: hasLabel ? waveformWidth : undefined }}
        >
          {barHeights.map((height, index) => {
            // Always use varied heights - in idle, use base multipliers for waveform shape
            const idleHeight = BASE_MULTIPLIERS[index] * minBarHeight * 1.5;
            // Map the entire audio range above the visible baseline; clamping the
            // scaled height to that baseline made quieter outer bars appear frozen.
            const activeHeight =
              minBarHeight + Math.max(0, Math.min(1, height)) * (maxBarHeight - minBarHeight);

            return (
              <div
                key={index}
                className={`rounded-full ${isActive || hasLabel ? 'bg-white' : 'bg-slate-400'}`}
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

      {hasLabel && (
        <span
          className={`relative z-10 text-xs font-semibold leading-none ${
            isActive || hasLabel ? 'text-white' : 'text-slate-100'
          }`}
        >
          {label}
        </span>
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
