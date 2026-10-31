import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

interface UseVoicePlaybackOptions {
  /** Volume level 0-1 (default: 1) */
  volume?: number;
  /** Enable debug logging */
  debug?: boolean;
  /** Called when playback starts */
  onPlaybackStart?: () => void;
  /** Called when playback ends */
  onPlaybackEnd?: () => void;
  /** Optional audio output device ID (set via AudioContext.setSinkId if available) */
  outputDeviceId?: string;
  /**
   * When true, audio is discarded instead of played.
   * Useful for disabling audio in background windows.
   */
  disabled?: boolean;
}

interface UseVoicePlaybackResult {
  /** Whether audio is currently playing */
  isPlaying: boolean;
  /** Current audio level for lip sync (0-1) */
  audioLevel: number;
  /** Timestamp when current audio buffer started playing (for phoneme sync) */
  audioStartTime: number | null;
  /** Play audio from ArrayBuffer (WAV format) */
  playAudio: (audioData: ArrayBuffer) => Promise<void>;
  /** Queue audio for playback */
  queueAudio: (audioData: ArrayBuffer) => void;
  /** Queue audio for playback and resolve when it finishes */
  queueAudioAndWait: (audioData: ArrayBuffer) => Promise<void>;
  /** Stop all playback */
  stopPlayback: () => void;
  /** Set volume (0-1) */
  setVolume: (volume: number) => void;
  /** Current volume */
  volume: number;
  /** Error if any */
  error: string | null;
}

/**
 * Hook for playing TTS audio received from voice WebSocket
 *
 * Features:
 * - Plays WAV audio received as ArrayBuffer from WebSocket
 * - Queues audio chunks for sequential playback
 * - Uses Web Audio API for low-latency playback
 * - Handles AudioContext initialization (user gesture required)
 */
export function useVoicePlayback(options: UseVoicePlaybackOptions = {}): UseVoicePlaybackResult {
  const {
    volume: initialVolume = 1,
    debug = false,
    onPlaybackStart,
    onPlaybackEnd,
    outputDeviceId,
    disabled = false,
  } = options;

  const [isPlaying, setIsPlaying] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [audioStartTime, setAudioStartTime] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [volume, setVolumeState] = useState(initialVolume);

  // Refs
  const audioContextRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  type QueuedAudio = {
    buffer: ArrayBuffer;
    resolve?: () => void;
    reject?: (error: unknown) => void;
  };
  const audioQueueRef = useRef<QueuedAudio[]>([]);
  const isProcessingRef = useRef(false);
  const currentSourceRef = useRef<AudioBufferSourceNode | null>(null);
  // Throttle audio level updates to prevent excessive re-renders
  const lastAudioLevelRef = useRef<number>(0);
  const lastAudioLevelTimeRef = useRef<number>(0);
  // Track disabled state for use in callbacks
  const disabledRef = useRef(disabled);
  const outputDeviceRef = useRef<string | undefined>(outputDeviceId);

  // Log helper
  const log = useCallback(
    (...args: any[]) => {
      if (debug) {
        console.log('🔊 [VoicePlayback]', ...args);
      }
    },
    [debug]
  );

  const applyOutputDevice = useCallback(
    async (ctx: AudioContext | null, deviceId?: string) => {
      if (!ctx) return;
      const sinkId = deviceId ?? 'default';
      const setSinkId = (ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> })
        .setSinkId;
      if (!setSinkId) {
        if (deviceId && deviceId !== 'default') {
          log('Audio output device selection not supported in this environment.');
        }
        return;
      }
      try {
        await setSinkId.call(ctx, sinkId);
        log('Audio output device set:', sinkId);
      } catch (err) {
        console.error('❌ Failed to set audio output device:', err);
      }
    },
    [log]
  );

  // Initialize AudioContext (must be called after user gesture)
  const ensureAudioContext = useCallback(async (): Promise<AudioContext | null> => {
    if (audioContextRef.current) {
      // Resume if suspended - must await to ensure context is ready
      if (audioContextRef.current.state === 'suspended') {
        log('AudioContext suspended, resuming...');
        try {
          await audioContextRef.current.resume();
          log('AudioContext resumed successfully, state:', audioContextRef.current.state);
        } catch (err) {
          console.error('❌ Failed to resume AudioContext:', err);
          return null;
        }
      }
      return audioContextRef.current;
    }

    try {
      const ctx = new AudioContext();
      audioContextRef.current = ctx;

      // Create analyser node for audio level detection (for lip sync)
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.1;
      analyserRef.current = analyser;

      // Create gain node for volume control
      const gainNode = ctx.createGain();
      gainNode.gain.value = volume;

      // Connect: source -> analyser -> gainNode -> destination
      analyser.connect(gainNode);
      gainNode.connect(ctx.destination);
      gainNodeRef.current = gainNode;

      log('AudioContext initialized with analyser, state:', ctx.state);

      // If context starts suspended (autoplay policy), resume it
      if (ctx.state === 'suspended') {
        log('New AudioContext suspended, resuming...');
        await ctx.resume();
        log('AudioContext resumed, state:', ctx.state);
      }

      await applyOutputDevice(ctx, outputDeviceRef.current);
      return ctx;
    } catch (err: any) {
      console.error('❌ Failed to create AudioContext:', err);
      setError(err.message || 'Failed to initialize audio');
      return null;
    }
  }, [applyOutputDevice, log, volume]);

  // Update audio level from analyser (for lip sync)
  // Throttled to prevent excessive re-renders (~80ms minimum between state updates)
  const updateAudioLevel = useCallback(() => {
    if (!analyserRef.current) {
      if (debug) console.log('[VoicePlayback] updateAudioLevel: no analyser');
      setAudioLevel(0);
      return;
    }

    const analyser = analyserRef.current;
    const dataArray = new Uint8Array(analyser.frequencyBinCount);
    analyser.getByteFrequencyData(dataArray);

    // Calculate RMS level
    let sum = 0;
    for (let i = 0; i < dataArray.length; i++) {
      sum += dataArray[i] * dataArray[i];
    }
    const rms = Math.sqrt(sum / dataArray.length) / 255;

    // Only apply minimum audio level when audio is ACTIVELY playing (buffer source exists)
    // This allows mouth to close during gaps between queued audio segments
    const isActivelyPlaying = currentSourceRef.current !== null;
    const effectiveLevel = isActivelyPlaying ? Math.max(0.3, rms) : rms;

    // Throttle state updates: only update if enough time has passed or level changed significantly
    const now = performance.now();
    const timeSinceLastUpdate = now - lastAudioLevelTimeRef.current;
    const levelDelta = Math.abs(effectiveLevel - lastAudioLevelRef.current);

    // Update state if: 80ms+ passed, or level changed by >0.15 (significant change)
    if (timeSinceLastUpdate >= 80 || levelDelta > 0.15) {
      lastAudioLevelRef.current = effectiveLevel;
      lastAudioLevelTimeRef.current = now;
      setAudioLevel(effectiveLevel);
    }

    // Continue animation loop while playing
    if (isProcessingRef.current) {
      animationFrameRef.current = requestAnimationFrame(updateAudioLevel);
    }
  }, [debug]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      if (animationFrameRef.current) {
        cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
      }
      if (currentSourceRef.current) {
        try {
          currentSourceRef.current.stop();
        } catch {
          // Ignore
        }
      }
      if (audioContextRef.current) {
        audioContextRef.current.close();
        audioContextRef.current = null;
      }
      gainNodeRef.current = null;
      analyserRef.current = null;
      audioQueueRef.current = [];
    };
  }, []);

  // Update gain when volume changes
  useEffect(() => {
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = volume;
    }
  }, [volume]);

  // Apply output device changes to the existing AudioContext when available
  useEffect(() => {
    outputDeviceRef.current = outputDeviceId;
    if (!audioContextRef.current) return;
    void applyOutputDevice(audioContextRef.current, outputDeviceId);
  }, [applyOutputDevice, outputDeviceId]);

  // Update disabled ref and stop playback when disabled changes to true
  // Use a grace period to avoid stopping audio on brief focus changes (e.g., during reconnection)
  const disableTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    disabledRef.current = disabled;

    // Clear any pending disable timer when focus is restored
    if (!disabled && disableTimerRef.current) {
      clearTimeout(disableTimerRef.current);
      disableTimerRef.current = null;
      return;
    }

    if (disabled) {
      // Grace period before stopping audio (500ms) - allows brief focus changes
      // during reconnection, approval dialogs, etc. without interrupting audio
      disableTimerRef.current = setTimeout(() => {
        disableTimerRef.current = null;
        // Re-check disabled state in case focus was restored during grace period
        if (!disabledRef.current) {
          return;
        }
        // Stop all playback when disabled (window lost focus)
        if (animationFrameRef.current) {
          cancelAnimationFrame(animationFrameRef.current);
          animationFrameRef.current = null;
        }
        if (currentSourceRef.current) {
          try {
            currentSourceRef.current.stop();
          } catch {
            // Ignore
          }
          currentSourceRef.current = null;
        }
        audioQueueRef.current = [];
        isProcessingRef.current = false;
        setIsPlaying(false);
        setAudioLevel(0);
      }, 500);
    }

    return () => {
      if (disableTimerRef.current) {
        clearTimeout(disableTimerRef.current);
        disableTimerRef.current = null;
      }
    };
  }, [disabled]);

  // Process audio queue
  const processQueue = useCallback(async () => {
    if (isProcessingRef.current || audioQueueRef.current.length === 0) {
      return;
    }

    // Set processing flag BEFORE any async operations to prevent race conditions
    // where multiple calls to processQueue pass the guard check simultaneously
    isProcessingRef.current = true;

    const ctx = await ensureAudioContext();
    if (!ctx) {
      console.error('❌ [VoicePlayback] Failed to get AudioContext, cannot play audio');
      isProcessingRef.current = false;
      return;
    }

    // Use flushSync to force synchronous state update
    // This fixes the race condition where the animation loop starts before
    // isSpeaking has propagated through the React component tree
    flushSync(() => {
      setIsPlaying(true);
    });
    onPlaybackStart?.();
    // Start audio level updates for lip sync (always start fresh)
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
    }
    animationFrameRef.current = requestAnimationFrame(updateAudioLevel);

    while (audioQueueRef.current.length > 0) {
      const queued = audioQueueRef.current.shift();
      if (!queued) continue;

      try {
        await playBuffer(ctx, queued.buffer);
        queued.resolve?.();
      } catch (err: any) {
        log('Failed to play audio:', err);
        queued.reject?.(err);
        // Continue with next chunk
      }
    }

    isProcessingRef.current = false;
    setIsPlaying(false);
    setAudioLevel(0);
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    onPlaybackEnd?.();
  }, [ensureAudioContext, log, onPlaybackStart, onPlaybackEnd, updateAudioLevel]);

  // Play a single audio buffer
  const playBuffer = useCallback(
    async (ctx: AudioContext, audioData: ArrayBuffer): Promise<void> => {
      log('Decoding audio data:', audioData.byteLength, 'bytes');

      // Decode audio data first (async operation outside Promise executor)
      let audioBuffer: AudioBuffer;
      try {
        audioBuffer = await ctx.decodeAudioData(audioData.slice(0));
        log('Audio decoded:', {
          duration: audioBuffer.duration.toFixed(2),
          sampleRate: audioBuffer.sampleRate,
          channels: audioBuffer.numberOfChannels,
        });
      } catch (err) {
        console.error('❌ [VoicePlayback] Failed to decode audio data:', err);
        throw err;
      }

      return new Promise<void>(resolve => {
        // Create source node
        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        currentSourceRef.current = source;

        // Connect source -> analyser (for lip sync) -> gainNode -> destination
        if (analyserRef.current) {
          source.connect(analyserRef.current);
          log('Connected source -> analyser');
        } else if (gainNodeRef.current) {
          source.connect(gainNodeRef.current);
          log('Connected source -> gainNode (no analyser)');
        } else {
          source.connect(ctx.destination);
          log('Connected source -> destination (no analyser/gainNode)');
        }

        source.onended = () => {
          currentSourceRef.current = null;
          setAudioStartTime(null); // Clear start time when buffer ends
          log('Audio playback ended');
          resolve();
        };

        source.start();
        setAudioStartTime(Date.now()); // Record when audio starts for phoneme sync
        log('Playing audio buffer:', audioBuffer.duration.toFixed(2), 'seconds');
      });
    },
    [log]
  );

  // Play audio immediately (skips queue)
  const playAudio = useCallback(
    async (audioData: ArrayBuffer): Promise<void> => {
      const ctx = await ensureAudioContext();
      if (!ctx) {
        throw new Error('AudioContext not available');
      }

      setIsPlaying(true);
      onPlaybackStart?.();

      try {
        await playBuffer(ctx, audioData);
      } finally {
        setIsPlaying(false);
        onPlaybackEnd?.();
      }
    },
    [ensureAudioContext, playBuffer, onPlaybackStart, onPlaybackEnd]
  );

  // Queue audio for playback
  const queueAudio = useCallback(
    (audioData: ArrayBuffer) => {
      // Discard audio when disabled (background window)
      if (disabledRef.current) {
        log('Audio discarded - playback disabled (window not focused)');
        return;
      }
      console.log(
        '[VoicePlayback] queueAudio called:',
        audioData.byteLength,
        'bytes, isProcessing:',
        isProcessingRef.current,
        'queueLength:',
        audioQueueRef.current.length
      );
      audioQueueRef.current.push({ buffer: audioData });
      processQueue();
    },
    [processQueue, log]
  );

  const queueAudioAndWait = useCallback(
    async (audioData: ArrayBuffer): Promise<void> => {
      // Resolve immediately when disabled to avoid blocking callers
      if (disabledRef.current) {
        log('Audio discarded - playback disabled (window not focused)');
        return;
      }

      return new Promise<void>((resolve, reject) => {
        audioQueueRef.current.push({ buffer: audioData, resolve, reject });
        processQueue();
      });
    },
    [processQueue, log]
  );

  // Stop playback
  const stopPlayback = useCallback(() => {
    // Stop audio level updates
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }

    // Stop current source
    if (currentSourceRef.current) {
      try {
        currentSourceRef.current.stop();
      } catch {
        // Ignore
      }
      currentSourceRef.current = null;
    }

    // Clear queue
    audioQueueRef.current = [];
    isProcessingRef.current = false;
    setIsPlaying(false);
    setAudioLevel(0);
  }, [log]);

  // Set volume
  const setVolume = useCallback(
    (newVolume: number) => {
      const clampedVolume = Math.max(0, Math.min(1, newVolume));
      setVolumeState(clampedVolume);
      log('Volume set to', clampedVolume);
    },
    [log]
  );

  return {
    isPlaying,
    audioLevel,
    audioStartTime,
    playAudio,
    queueAudio,
    queueAudioAndWait,
    stopPlayback,
    setVolume,
    volume,
    error,
  };
}
