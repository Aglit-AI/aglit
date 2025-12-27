import { useCallback, useEffect, useRef, useState } from 'react';

interface UseVoicePlaybackOptions {
  /** Volume level 0-1 (default: 1) */
  volume?: number;
  /** Enable debug logging */
  debug?: boolean;
  /** Called when playback starts */
  onPlaybackStart?: () => void;
  /** Called when playback ends */
  onPlaybackEnd?: () => void;
}

interface UseVoicePlaybackResult {
  /** Whether audio is currently playing */
  isPlaying: boolean;
  /** Play audio from ArrayBuffer (WAV format) */
  playAudio: (audioData: ArrayBuffer) => Promise<void>;
  /** Queue audio for playback */
  queueAudio: (audioData: ArrayBuffer) => void;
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
  const { volume: initialVolume = 1, debug = false, onPlaybackStart, onPlaybackEnd } = options;

  const [isPlaying, setIsPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [volume, setVolumeState] = useState(initialVolume);

  // Refs
  const audioContextRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const audioQueueRef = useRef<ArrayBuffer[]>([]);
  const isProcessingRef = useRef(false);
  const currentSourceRef = useRef<AudioBufferSourceNode | null>(null);

  // Log helper
  const log = useCallback(
    (...args: any[]) => {
      if (debug) {
        console.log('🔊 [VoicePlayback]', ...args);
      }
    },
    [debug]
  );

  // Initialize AudioContext (must be called after user gesture)
  const ensureAudioContext = useCallback((): AudioContext | null => {
    if (audioContextRef.current) {
      // Resume if suspended
      if (audioContextRef.current.state === 'suspended') {
        audioContextRef.current.resume();
      }
      return audioContextRef.current;
    }

    try {
      const ctx = new AudioContext();
      audioContextRef.current = ctx;

      // Create gain node for volume control
      const gainNode = ctx.createGain();
      gainNode.gain.value = volume;
      gainNode.connect(ctx.destination);
      gainNodeRef.current = gainNode;

      log('AudioContext initialized');
      return ctx;
    } catch (err: any) {
      console.error('❌ Failed to create AudioContext:', err);
      setError(err.message || 'Failed to initialize audio');
      return null;
    }
  }, [log, volume]);

  // Clean up on unmount
  useEffect(() => {
    return () => {
      if (currentSourceRef.current) {
        try {
          currentSourceRef.current.stop();
        } catch (e) {
          // Ignore
        }
      }
      if (audioContextRef.current) {
        audioContextRef.current.close();
        audioContextRef.current = null;
      }
      gainNodeRef.current = null;
      audioQueueRef.current = [];
    };
  }, []);

  // Update gain when volume changes
  useEffect(() => {
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = volume;
    }
  }, [volume]);

  // Process audio queue
  const processQueue = useCallback(async () => {
    if (isProcessingRef.current || audioQueueRef.current.length === 0) {
      return;
    }

    const ctx = ensureAudioContext();
    if (!ctx) return;

    isProcessingRef.current = true;

    if (!isPlaying) {
      setIsPlaying(true);
      onPlaybackStart?.();
    }

    while (audioQueueRef.current.length > 0) {
      const audioData = audioQueueRef.current.shift();
      if (!audioData) continue;

      try {
        await playBuffer(ctx, audioData);
      } catch (err: any) {
        log('Failed to play audio:', err);
        // Continue with next chunk
      }
    }

    isProcessingRef.current = false;
    setIsPlaying(false);
    onPlaybackEnd?.();
  }, [ensureAudioContext, isPlaying, log, onPlaybackStart, onPlaybackEnd]);

  // Play a single audio buffer
  const playBuffer = useCallback(
    async (ctx: AudioContext, audioData: ArrayBuffer): Promise<void> => {
      // Decode audio data first (async operation outside Promise executor)
      const audioBuffer = await ctx.decodeAudioData(audioData.slice(0));

      return new Promise<void>(resolve => {
        // Create source node
        const source = ctx.createBufferSource();
        source.buffer = audioBuffer;
        currentSourceRef.current = source;

        // Connect through gain node for volume control
        if (gainNodeRef.current) {
          source.connect(gainNodeRef.current);
        } else {
          source.connect(ctx.destination);
        }

        source.onended = () => {
          currentSourceRef.current = null;
          resolve();
        };

        source.start();
        log('Playing audio buffer:', audioBuffer.duration.toFixed(2), 'seconds');
      });
    },
    [log]
  );

  // Play audio immediately (skips queue)
  const playAudio = useCallback(
    async (audioData: ArrayBuffer): Promise<void> => {
      const ctx = ensureAudioContext();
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
      log('Queuing audio:', audioData.byteLength, 'bytes');
      audioQueueRef.current.push(audioData);
      processQueue();
    },
    [log, processQueue]
  );

  // Stop playback
  const stopPlayback = useCallback(() => {
    log('Stopping playback');

    // Stop current source
    if (currentSourceRef.current) {
      try {
        currentSourceRef.current.stop();
      } catch (e) {
        // Ignore
      }
      currentSourceRef.current = null;
    }

    // Clear queue
    audioQueueRef.current = [];
    isProcessingRef.current = false;
    setIsPlaying(false);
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
    playAudio,
    queueAudio,
    stopPlayback,
    setVolume,
    volume,
    error,
  };
}
