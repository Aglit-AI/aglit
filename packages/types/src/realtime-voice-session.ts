type Source = 'turn' | 'delegation';

/** Endpointed user turns and client delegations describe the same request. */
export class RealtimeVoiceTurnDispatcher {
  private seen = new Set<string>();
  private unmatched: { source: Source; text: string; at: number }[] = [];
  constructor(
    private dispatch: (text: string) => void,
    private now = () => Date.now()
  ) {}

  accept(source: Source, transcript: string, id?: string): void {
    const text = transcript.trim();
    if (!text) return;
    if (id) {
      const key = `${source}:${id}`;
      if (this.seen.has(key)) return;
      this.seen.add(key);
    }
    const at = this.now();
    this.unmatched = this.unmatched.filter(item => at - item.at < 30_000);
    const paired = this.unmatched.findIndex(item => item.source !== source && item.text === text);
    if (paired !== -1) {
      this.unmatched.splice(paired, 1);
      return;
    }
    this.unmatched.push({ source, text, at });
    this.dispatch(text);
  }
}

export interface RealtimeVoiceTrack { stop(): void }
export interface RealtimeVoiceStream { getTracks(): RealtimeVoiceTrack[] }
export interface RealtimeVoiceTrackEvent { streams: RealtimeVoiceStream[]; track: RealtimeVoiceTrack }
export interface RealtimeVoiceDescription { type: 'offer' | 'answer'; sdp?: string }
export interface RealtimeVoiceChannel {
  readyState: string;
  onmessage: ((event: { data: string }) => void) | null;
  onclose: (() => void) | null;
  onopen?: (() => void) | null;
  send(message: string): void;
  close(): void;
}
export interface RealtimeVoicePeer {
  connectionState: string;
  readonly localDescription?: RealtimeVoiceDescription | null;
  readonly iceGatheringState?: string;
  onicegatheringstatechange?: (() => void) | null;
  ontrack: ((event: RealtimeVoiceTrackEvent) => void) | null;
  onconnectionstatechange: (() => void) | null;
  addTrack(track: RealtimeVoiceTrack, stream: RealtimeVoiceStream): unknown;
  createDataChannel(label: string): RealtimeVoiceChannel;
  createOffer(): Promise<RealtimeVoiceDescription>;
  setLocalDescription(description: RealtimeVoiceDescription): Promise<unknown>;
  setRemoteDescription(description: RealtimeVoiceDescription): Promise<unknown>;
  getStats(): Promise<{ forEach(callback: (report: { type: string; kind?: string; audioLevel?: number }) => void): void }>;
  getReceivers(): { track?: RealtimeVoiceTrack }[];
  close(): void;
}
async function localVoiceOffer(peer: RealtimeVoicePeer, fallback: RealtimeVoiceDescription, signal: AbortSignal) {
  const gathering = () => peer.iceGatheringState === 'new' || peer.iceGatheringState === 'gathering';
  if (gathering() && !signal.aborted) await new Promise<void>(resolve => {
    const previous = peer.onicegatheringstatechange;
    const done = () => {
      clearTimeout(timer);
      peer.onicegatheringstatechange = previous;
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, 2000);
    peer.onicegatheringstatechange = () => { if (!gathering()) done(); };
    signal.addEventListener('abort', done, { once: true });
    if (!gathering() || signal.aborted) done();
  });
  return peer.localDescription?.sdp ?? fallback.sdp;
}

export interface RealtimeVoiceOutput {
  muted: boolean;
  setStream(stream: RealtimeVoiceStream | null): void;
  play(): Promise<void>;
  pause(): void;
  remove(): void;
}
export interface RealtimeVoiceEnvironment {
  /** Native owns conversation turns, tools, speech and interruption. */
  nativeConversation?: boolean;
  capture(constraints: { audio: { echoCancellation: boolean; noiseSuppression: boolean; autoGainControl: boolean; deviceId?: { ideal: string } } }): Promise<RealtimeVoiceStream>;
  createPeer(): RealtimeVoicePeer;
  createOutput(): RealtimeVoiceOutput;
  incomingStream(event: RealtimeVoiceTrackEvent): RealtimeVoiceStream;
  /** The shell supplies its authenticated gateway client; this core carries no credentials. */
  answerOffer(sdp: string, signal: AbortSignal): Promise<{ sdp: string }>;
  onTiming?(stage: string, elapsedMs: number): void;
}

/** Hermes need not provide the browser TextEncoder global. Count Unicode scalar UTF-8 bytes. */
export function voiceUtf8Length(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const point = character.codePointAt(0)!;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
  }
  return bytes;
}

export type RealtimeVoiceEvent =
  | { type: 'ready' }
  | { type: 'partial'; text: string }
  | { type: 'request'; text: string }
  | { type: 'speaking'; active: boolean }
  | { type: 'level'; value: number }
  | { type: 'output-level'; value: number }
  | { type: 'error'; message: string; reason?: 'transport' | 'timeout' };

/** OAuth call protocol shared by browser and native audio adapters. */
export class RealtimeVoiceSession {
  private peer: RealtimeVoicePeer | null = null;
  private channel: RealtimeVoiceChannel | null = null;
  private microphone: RealtimeVoiceStream | null = null;
  private output: RealtimeVoiceOutput | null = null;
  private controller = new AbortController();
  private stopped = false;
  private levelTimer: ReturnType<typeof setInterval> | null = null;
  private seenDelegations = new Set<string>();
  private pendingSpeech: string[] = [];
  private ready = false;
  private turns = new RealtimeVoiceTurnDispatcher(text => this.emit({ type: 'request', text }));
  private speechInFlight = false;
  private speechTailTimer: ReturnType<typeof setTimeout> | null = null;
  private readyTimeout: ReturnType<typeof setTimeout> | null = null;
  private outputLevelSeen = false;
  private outputSpeaking = false;
  private lastOutputAudioAt = 0;

  private setOutputSpeaking(active: boolean): void {
    if (this.outputSpeaking === active) return;
    this.outputSpeaking = active;
    this.emit({ type: 'speaking', active });
  }

  constructor(
    private emit: (event: RealtimeVoiceEvent) => void,
    private environment: RealtimeVoiceEnvironment
  ) {}

  async start(deviceId?: string): Promise<void> {
    const now = () => globalThis.performance?.now() ?? Date.now();
    const startedAt = now();
    const timing = (stage: string) => {
      try { this.environment.onTiming?.(stage, Math.round(now() - startedAt)); }
      catch { /* Diagnostics must not change the call. */ }
    };
    try {
      // Request permission from the user's Start voice gesture, never on page load.
      const microphone = await this.environment.capture({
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
      timing('capture-ready');
      // A saved native chat may need its original provider owner resumed first.
      // Keep capture permission separate and allow that bounded cold startup.
      this.readyTimeout = setTimeout(
        () => this.fail('Voice took too long to connect. Please try again.', 'timeout'),
        this.environment.nativeConversation ? 60_000 : 20_000
      );
      const peer = this.environment.createPeer();
      this.peer = peer;
      microphone.getTracks().forEach(track => peer.addTrack(track, microphone));
      const output = this.environment.createOutput();
      output.muted = !this.environment.nativeConversation;

      this.output = output;
      peer.ontrack = event => {
        if (this.stopped) {
          event.track.stop();
          return;
        }
        output.setStream(this.environment.incomingStream(event));
        void output
          .play()
          .catch(() => this.fail('Audio playback was blocked. Stop voice and tap Speak again.'));
      };
      let peerConnected = false;
      peer.onconnectionstatechange = () => {
        if (!peerConnected && peer.connectionState === 'connected') {
          peerConnected = true;
          timing('peer-connected');
        }
        if (peer.connectionState === 'failed')
          this.fail('Voice connection was lost. Tap Speak to reconnect.', 'transport');
      };
      const channel = peer.createDataChannel('oai-events');
      this.channel = channel;
      channel.onopen = () => {
        timing('data-channel-open');
        this.flushSpeech();
      };
      channel.onmessage = event => {
        if (this.stopped) return;
        try {
          this.receive(JSON.parse(event.data));
        } catch {
          /* Ignore invalid transport frames. */
        }
      };
      channel.onclose = () => {
        if (!this.stopped) this.fail('Voice disconnected. Tap Speak to reconnect.', 'transport');
      };
      const offer = await peer.createOffer();
      if (this.stopped) return;
      timing('offer-created');
      await peer.setLocalDescription(offer);
      if (this.stopped) return;
      // The gateway exchanges one SDP offer and answer with no candidate trickle.
      const localSdp = await localVoiceOffer(peer, offer, this.controller.signal);
      if (this.stopped) return;
      if (!localSdp) throw new Error('Unable to prepare a voice offer.');
      timing('offer-sent');
      const answer = await this.environment.answerOffer(localSdp, this.controller.signal);
      if (this.stopped) return;
      timing('answer-received');
      await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      if (this.stopped) return;
      timing('answer-applied');
      // A suspended/busy native bridge can take longer than the sample interval.
      // Keep a single request in flight rather than accumulate bridge callbacks.
      let statsPending = false;
      this.levelTimer = setInterval(() => {
        if (this.stopped || statsPending) return;
        statsPending = true;
        void peer
          .getStats()
          .then(stats => {
            if (this.stopped) return;
            stats.forEach(report => {
              if (report.type === 'inbound-rtp' && report.kind === 'audio' && typeof report.audioLevel === 'number' && Number.isFinite(report.audioLevel)) {
                const level = Math.min(1, Math.max(0, report.audioLevel));
                this.emit({ type: 'output-level', value: level });
                if (this.environment.nativeConversation) {
                  // Transcript completion can precede playback, and native voice
                  // need not send a transcript event before its first audio packet.
                  this.outputLevelSeen = true;
                  if (level > 0.005) this.lastOutputAudioAt = Date.now();
                  this.setOutputSpeaking(this.lastOutputAudioAt > 0 && Date.now() - this.lastOutputAudioAt < 450);
                }
              }
              if (report.type === 'media-source' && report.kind === 'audio') {
                this.emit({
                  type: 'level',
                  value: Math.min(1, Number(report.audioLevel ?? 0) * 3),
                });
              }
            });
          })
          .catch(() => {})
          .finally(() => {
            statsPending = false;
          });
      }, 150);
    } catch (error) {
      if (this.stopped) return;
      this.stop();
      throw error;
    }
  }

  private clearReadyTimeout(): void {
    if (this.readyTimeout) clearTimeout(this.readyTimeout);
    this.readyTimeout = null;
  }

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
        if (this.environment.nativeConversation) break;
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
        if (this.environment.nativeConversation) {
          if (!this.outputLevelSeen) this.setOutputSpeaking(true);
        } else if (this.speechInFlight) this.emit({ type: 'speaking', active: true });
        break;
      case 'turn.done':
        if (event.turn?.role === 'user' && typeof event.turn.transcript === 'string') {
          // The original native thread already owns this utterance and its reply.
          // Keep the completed transcript visible without queueing a second user
          // turn or letting the legacy outbox failure tear down its audio call.
          if (this.environment.nativeConversation)
            this.emit({ type: 'partial', text: event.turn.transcript });
          else this.turns.accept('turn', event.turn.transcript, event.turn.id);
        }
        if (event.turn?.role === 'assistant' && this.environment.nativeConversation) {
          if (!this.outputLevelSeen) this.setOutputSpeaking(false);
        } else if (event.turn?.role === 'assistant' && this.speechInFlight) {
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
    if (this.environment.nativeConversation || this.stopped || !text.trim()) return;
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

    let chunk = '';
    for (const character of text) {
      if (voiceUtf8Length(chunk + character) > 500) {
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

  private fail(message: string, reason?: 'transport' | 'timeout'): void {
    if (this.stopped) return;
    this.stop();
    this.emit({ type: 'error', message, reason });
  }

  stop(): void {
    this.stopped = true;
    this.controller.abort();
    this.clearReadyTimeout();
    if (this.levelTimer) clearInterval(this.levelTimer);
    this.levelTimer = null;
    if (this.speechTailTimer) clearTimeout(this.speechTailTimer);
    this.speechTailTimer = null;
    if (!this.environment.nativeConversation && this.channel?.readyState === 'open') {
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
      this.output.setStream(null);
      this.output.remove();
    }
    this.output = null;
    this.pendingSpeech = [];
    this.speechInFlight = false;
    this.setOutputSpeaking(false);
  }
}
