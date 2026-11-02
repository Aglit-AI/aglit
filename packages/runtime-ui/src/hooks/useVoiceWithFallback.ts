import { useCallback, useEffect, useRef, useState } from 'react';
import { typedApi } from '../api/desktop-api';
import { useOAuthRealtimeVoice, type UseOAuthRealtimeVoiceOptions } from './useOAuthRealtimeVoice';
import { useVoiceService } from './useVoiceService';
import { useVoiceServiceStore } from '../stores/voiceServiceStore';

let stopActiveVoice: (() => void) | null = null;

const isMicrophoneDenial = (cause: unknown): boolean =>
  cause instanceof Error && (['NotAllowedError', 'SecurityError', 'NotFoundError'].includes(cause.name) ||
    /unsupported|not supported|microphone permission/i.test(cause.message));

/** Keep canonical chat delivery when realtime is unavailable; Cartesia owns audio only. */
export function useVoiceWithFallback(options: UseOAuthRealtimeVoiceOptions) {
  const latest = useRef(options);
  latest.current = options;
  const [transport, setTransport] = useState<'realtime' | 'cartesia'>('realtime');
  const [fallbackError, setFallbackError] = useState<string | null>(null);
  const mode = useRef<'idle' | 'realtime' | 'cartesia'>('idle');
  const generation = useRef(0);
  const realtime = useOAuthRealtimeVoice(options);
  const cartesia = useVoiceService({
    ...options,
    serverLoop: false,
    onTranscription: text =>
      (latest.current.onRealtimeTurn ?? latest.current.onTranscription)?.(text),
    onPartialTranscription: text =>
      (latest.current.onRealtimeTranscript ?? latest.current.onPartialTranscription)?.(text),
  });
  const current = useRef({ realtime, cartesia });
  current.current = { realtime, cartesia };
  const stop = useCallback(() => {
    generation.current += 1;
    const previous = mode.current;
    mode.current = 'idle';
    if (stopActiveVoice === stop) stopActiveVoice = null;
    current.current.realtime.cancelRecording();
    if (previous === 'cartesia') current.current.cartesia.disconnectWebSocket();
  }, []);
  const startFallback = useCallback(async (epoch: number, sessionId?: string) => {
    if (generation.current !== epoch || mode.current !== 'realtime') return;
    // Release the WebRTC/native microphone before Cartesia acquires it.
    current.current.realtime.cancelRecording();
    mode.current = 'cartesia';
    setTransport('cartesia');
    setFallbackError(null);
    try {
      await current.current.cartesia.startRecording(sessionId);
      if (generation.current !== epoch) return;
      const audio = useVoiceServiceStore.getState();
      if (!audio.isCapturing) throw new Error(audio.error || 'Cartesia microphone capture did not start.');
    } catch (cause) {
      if (generation.current === epoch) {
        stop();
        setFallbackError(cause instanceof Error ? cause.message : 'Unable to start Cartesia voice.');
      }
      throw cause;
    }
  }, [stop]);
  const session = useRef<string | undefined>(undefined);
  const startRecording = useCallback(async (sessionId?: string) => {
    if (latest.current.disabled || mode.current !== 'idle') return;
    stopActiveVoice?.();
    stopActiveVoice = stop;
    const epoch = ++generation.current;
    mode.current = 'realtime';
    session.current = sessionId;
    setTransport('realtime');
    setFallbackError(null);
    try {
      await current.current.realtime.startRecording(sessionId);
    } catch (cause) {
      if (generation.current !== epoch) return;
      if (isMicrophoneDenial(cause)) {
        stop();
        throw cause;
      }
      await startFallback(epoch, sessionId);
    }
  }, [startFallback, stop]);
  useEffect(() => {
    if (realtime.error && mode.current === 'realtime') {
      void startFallback(generation.current, session.current).catch(() => {});
    }
  }, [realtime.error, startFallback]);
  useEffect(() => {
    stop();
    return stop;
  }, [options.agentId, options.sessionId, stop]);
  useEffect(() => {
    if (options.disabled) stop();
  }, [options.disabled, stop]);
  useEffect(() => {
    const hidden = () => { if (document.visibilityState === 'hidden' &&
      (mode.current === 'cartesia' || !window.__AGLIT_NATIVE_REALTIME_VOICE__)) stop(); };
    window.addEventListener('pagehide', stop);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', stop);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [stop]);
  const speakText = useCallback((text: string) => {
    if (mode.current === 'realtime') {
      current.current.realtime.speakText(text);
      return;
    }
    if (mode.current !== 'cartesia' || !text.trim()) return;
    const epoch = generation.current;
    // TTS never re-enters the text-message/provider invocation path.
    void typedApi.post('/system/voice/tts/preview', { text }).then(result => {
      if (generation.current !== epoch || mode.current !== 'cartesia') return;
      if (!result.success) throw new Error('Cartesia speech synthesis failed.');
      const audio = Uint8Array.from(atob(result.audio), character => character.charCodeAt(0));
      latest.current.onTTSAudio?.(audio.buffer);
    }).catch(cause => {
      if (generation.current === epoch)
        setFallbackError(cause instanceof Error ? cause.message : 'Cartesia speech synthesis failed.');
    });
  }, []);
  return {
    ...(transport === 'cartesia' ? cartesia : realtime),
    transport,
    error: fallbackError ?? (transport === 'cartesia' ? cartesia.error : realtime.error),
    startRecording,
    stopRecording: async () => { stop(); return null; },
    cancelRecording: stop,
    disconnectWebSocket: stop,
    connectWebSocket: async () => {},
    sendTextMessage: (text: string) =>
      (latest.current.onRealtimeTurn ?? latest.current.onTranscription)?.(text),
    speakText,
  };
}
