import { createPublicApiClient } from '@aglit-ai/public-api-client';
import { getRemotePublicApiAuthHeaders } from '../config/api-auth-storage';
import { RealtimeVoiceTurnDispatcher } from './realtimeVoiceTurnDispatcher';

export type RealtimeVoiceEvent =
  | { type: 'ready' }
  | { type: 'partial'; text: string }
  | { type: 'request'; text: string }
  | { type: 'speaking'; active: boolean }
  | { type: 'level'; value: number }
  | { type: 'error'; message: string };

/** One foreground-only OAuth call. No credentials, PCM websocket, or Cartesia client. */
export class OAuthRealtimeVoice {
  private peer: RTCPeerConnection | null = null;
  private channel: RTCDataChannel | null = null;
  private microphone: MediaStream | null = null;
  private output: HTMLAudioElement | null = null;
  private controller = new AbortController();
  private stopped = false;
  private levelTimer: ReturnType<typeof setInterval> | null = null;
  private seenDelegations = new Set<string>();
  private pendingSpeech: string[] = [];
  private ready = false;
  private turns = new RealtimeVoiceTurnDispatcher(text => this.emit({ type: 'request', text }));
  private speechInFlight = false;
  private speechTailTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private emit: (event: RealtimeVoiceEvent) => void) {}

  async start(deviceId?: string): Promise<void> {
    try {
      // Request permission from the user's Start voice gesture, never on page load.
      const microphone = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          ...(deviceId ? { deviceId: { ideal: deviceId } } : {}),
        },
      });
      if (this.stopped) {
        microphone.getTracks().forEach(track => track.stop());
        return;
      }
      this.microphone = microphone;
      const peer = new RTCPeerConnection();
      this.peer = peer;
      microphone.getTracks().forEach(track => peer.addTrack(track, microphone));
      const output = document.createElement('audio');
      output.autoplay = true;
      output.muted = true; // Unsolicited model speech never reaches the user's speaker.
      output.setAttribute('playsinline', '');
      this.output = output;
      peer.ontrack = event => {
        output.srcObject = event.streams[0] ?? new MediaStream([event.track]);
        void output
          .play()
          .catch(() => this.fail('Audio playback was blocked. Stop voice and tap Speak again.'));
      };
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === 'failed')
          this.fail('Voice connection was lost. Tap Speak to reconnect.');
      };
      const channel = peer.createDataChannel('oai-events');
      this.channel = channel;
      channel.onmessage = event => {
        if (this.stopped) return;
        try {
          this.receive(JSON.parse(event.data));
        } catch {
          /* Ignore invalid transport frames. */
        }
      };
      channel.onclose = () => {
        if (!this.stopped) this.fail('Voice disconnected. Tap Speak to reconnect.');
      };
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      const client = createPublicApiClient({
        baseUrl: window.location.origin,
        credentials: 'include',
        resolveHeaders: () => getRemotePublicApiAuthHeaders(),
      });
      const answer = await client.invoke(
        '/models/voice/realtime',
        { sdp: offer.sdp! },
        {
          signal: this.controller.signal,
        }
      );
      if (this.stopped) return;
      await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      const timeout = setTimeout(
        () => this.fail('Voice took too long to connect. Please try again.'),
        20_000
      );
      this.controller.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
      this.levelTimer = setInterval(() => {
        if (this.stopped) return;
        void peer
          .getStats()
          .then(stats => {
            stats.forEach(report => {
              if (report.type === 'media-source' && report.kind === 'audio') {
                this.emit({
                  type: 'level',
                  value: Math.min(1, Number(report.audioLevel ?? 0) * 3),
                });
              }
            });
          })
          .catch(() => {});
      }, 150);
      // Ready clears the timeout without terminating the call's abort controller.
      this.clearReadyTimeout = () => clearTimeout(timeout);
      if (this.ready) this.clearReadyTimeout();
    } catch (error) {
      if (this.stopped) return;
      this.stop();
      throw error;
    }
  }

  private clearReadyTimeout = () => {};

  private receive(event: Record<string, any>): void {
    switch (event.type) {
      case 'session.started':
      case 'session.updated':
        if (!this.ready) {
          this.ready = true;
          this.clearReadyTimeout();
          this.emit({ type: 'ready' });
          this.flushSpeech();
        }
        break;
      case 'input_transcript.added':
        if (typeof event.item?.text === 'string')
          this.emit({ type: 'partial', text: event.item.text });
        break;
      case 'delegation.created': {
        const item = event.item;
        if (
          item?.type !== 'delegation' ||
          item.target !== 'client' ||
          typeof item.id !== 'string' ||
          this.seenDelegations.has(item.id)
        )
          return;
        this.seenDelegations.add(item.id);
        const text = Array.isArray(item.content)
          ? item.content
              .filter((part: any) => part.type === 'input_text' && typeof part.text === 'string')
              .map((part: any) => part.text)
              .join('')
              .trim()
          : '';
        if (text) this.turns.accept('delegation', text, item.id);
        break;
      }
      case 'output_transcript.added':
        if (this.speechInFlight) this.emit({ type: 'speaking', active: true });
        break;
      case 'turn.done':
        if (event.turn?.role === 'user' && typeof event.turn.transcript === 'string') {
          this.turns.accept('turn', event.turn.transcript, event.turn.id);
        }
        if (event.turn?.role === 'assistant') {
          // The final data event can precede the last Opus packets at the speaker.
          if (this.speechTailTimer) clearTimeout(this.speechTailTimer);
          this.speechTailTimer = setTimeout(() => {
            if (this.stopped) return;
            this.speechInFlight = false;
            if (this.output) this.output.muted = true;
            this.emit({ type: 'speaking', active: false });
            this.flushSpeech();
          }, 500);
        }
        break;
      case 'error':
        this.fail('Voice service returned an error. Stop voice and try again.');
        break;
    }
  }

  speak(text: string): void {
    if (this.stopped || !text.trim()) return;
    this.pendingSpeech.push(text);
    this.flushSpeech();
  }

  private flushSpeech(): void {
    if (this.stopped || !this.ready || this.channel?.readyState !== 'open' || this.speechInFlight)
      return;
    const text = this.pendingSpeech.shift();
    if (!text) return;
    this.speechInFlight = true;
    if (this.output) this.output.muted = false;
    // The Codex v3 speakable channel chunks by UTF-8 bytes, not JS characters.
    const encoder = new TextEncoder();
    let chunk = '';
    for (const character of text) {
      if (encoder.encode(chunk + character).length > 500) {
        this.appendSpeech(chunk);
        chunk = '';
      }
      chunk += character;
    }
    if (chunk) this.appendSpeech(chunk);
  }

  private appendSpeech(text: string): void {
    this.channel?.send(
      JSON.stringify({
        type: 'session.context.append',
        channel: 'speakable',
        content: [{ type: 'input_text', text }],
      })
    );
  }

  private fail(message: string): void {
    if (this.stopped) return;
    this.stop();
    this.emit({ type: 'error', message });
  }

  stop(): void {
    this.stopped = true;
    this.controller.abort();
    this.clearReadyTimeout();
    if (this.levelTimer) clearInterval(this.levelTimer);
    this.levelTimer = null;
    if (this.speechTailTimer) clearTimeout(this.speechTailTimer);
    this.speechTailTimer = null;
    if (this.channel?.readyState === 'open') {
      try {
        this.channel.send(JSON.stringify({ type: 'session.close' }));
      } catch {
        /* Transport already closed. */
      }
    }
    this.channel?.close();
    this.channel = null;
    this.peer?.getReceivers().forEach(receiver => receiver.track?.stop());
    this.peer?.close();
    this.peer = null;
    this.microphone?.getTracks().forEach(track => track.stop());
    this.microphone = null;
    if (this.output) {
      this.output.pause();
      this.output.srcObject = null;
      this.output.remove();
    }
    this.output = null;
    this.pendingSpeech = [];
    this.speechInFlight = false;
  }
}
