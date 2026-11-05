/** Local speech is opt-in through the existing runtime speech endpoint settings. */
export function hasCustomSpeechEndpoints(settings: {
  sttProvider: string | null;
  ttsProvider: string | null;
  sttEndpointId: string | null;
  ttsEndpointId: string | null;
  customEndpoints: { id: string; capabilities: string[] }[];
}): boolean {
  return settings.sttProvider === 'custom' && settings.ttsProvider === 'custom' &&
    (['stt', 'tts'] as const).every(capability => settings.customEndpoints.some(endpoint =>
      endpoint.id === settings[`${capability}EndpointId`] &&
      endpoint.capabilities.includes(capability)));
}

/** One serial playback queue. Cancellation retires both queued and in-flight synthesis. */
export class LocalSpeechPlayback {
  private controller = new AbortController();
  private tail: Promise<void> = Promise.resolve();
  constructor(private audio: {
    synthesize(text: string, signal: AbortSignal): Promise<ArrayBuffer>;
    play(audio: ArrayBuffer): Promise<void>;
    stop(): void;
    error(error: unknown): void;
  }) {}

  speak(text: string): void {
    if (!text.trim()) return;
    const signal = this.controller.signal;
    this.tail = this.tail.then(async () => {
      if (signal.aborted) return;
      const audio = await this.audio.synthesize(text, signal);
      if (!signal.aborted) await this.audio.play(audio);
    }).catch(error => { if (!signal.aborted) this.audio.error(error); });
  }

  stop(): void {
    this.controller.abort();
    this.controller = new AbortController();
    this.tail = Promise.resolve();
    this.audio.stop();
  }
}
