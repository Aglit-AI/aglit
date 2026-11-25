export interface NativeScreenControlAudioChunk {
  format: 'pcm_f32le'; sampleRate: 48000; channels: 2; frames: number;
  data: string; sequence: number; timestampUs: number; droppedFrames: number;
}
export function decodeScreenControlAudioChunk(
  input: unknown, previous?: {sequence: number; timestampUs: number}
): {chunk: NativeScreenControlAudioChunk; samples: Float32Array} {
  const c = input as NativeScreenControlAudioChunk;
  if (!c || c.format !== 'pcm_f32le' || c.sampleRate !== 48000 || c.channels !== 2 ||
      !Number.isSafeInteger(c.frames) || c.frames < 0 || c.frames > 4800 ||
      typeof c.data !== 'string' || c.data.length > 51200 ||
      !Number.isSafeInteger(c.sequence) || c.sequence < 0 ||
      !Number.isSafeInteger(c.timestampUs) || c.timestampUs < 0 ||
      !Number.isSafeInteger(c.droppedFrames) || c.droppedFrames < 0 ||
      (previous && (c.sequence < previous.sequence || c.timestampUs < previous.timestampUs ||
        (c.frames > 0 && c.sequence === previous.sequence)))) {
    throw Error('Invalid Screen Control audio chunk');
  }
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(c.data))
    throw Error('Invalid Screen Control audio encoding');
  const raw = atob(c.data);
  if (raw.length !== c.frames * c.channels * 4) throw Error('Invalid Screen Control audio size');
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const samples = new Float32Array(c.frames * c.channels);
  for (let i = 0; i < samples.length; i++) {
    const value = view.getFloat32(i * 4, true);
    if (!Number.isFinite(value) || Math.abs(value) > 1) throw Error('Invalid Screen Control audio sample');
    samples[i] = value;
  }
  return {chunk:c, samples};
}

type AudioReply = {success?: boolean; error?: string; audioCaptureId?: string; audio?: unknown};
type Invoke = (channel: string, payload: Record<string, unknown>) => Promise<unknown>;
type Holder = {target: Record<string, unknown>; onUnavailable: () => void; track: MediaStreamTrack};
type Lease = {captureId: string; holder: Holder};

/** The native side admits one system-audio capture at a time, bound to the
 * WebRTC session that started it. Every connection on this host that wants
 * speaker audio for the same display shares that one capture and gets its own
 * clone of the track. When the connection that owns the native lease goes away
 * (a reconnect, a second viewer leaving first), the lease is handed to another
 * connection that still wants sound instead of failing everyone else.
 */
class SharedScreenControlAudio {
  private readonly holders: Holder[] = [];
  private readonly sources = new Set<AudioBufferSourceNode>();
  private readonly destination: MediaStreamAudioDestinationNode;
  private lease: Lease | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private previous: {sequence: number; timestampUs: number} | undefined;
  private nextAt = 0;
  private loopRunning = false;
  stopped = false;

  constructor(private readonly invoke: Invoke,
    private readonly context: AudioContext, private readonly onDisposed: (source: SharedScreenControlAudio) => void) {
    this.destination = context.createMediaStreamDestination();
  }

  static async create(invoke: Invoke, onDisposed: (source: SharedScreenControlAudio) => void) {
    const context = new AudioContext({sampleRate:48000});
    try {
      await context.resume();
      if (context.state !== 'running') throw Error('Screen Control audio context unavailable');
      return new SharedScreenControlAudio(invoke, context, onDisposed);
    } catch (error) { void context.close().catch(() => {}); throw error; }
  }

  async acquire(target: Record<string, unknown>, onUnavailable: () => void): Promise<{track: MediaStreamTrack; cleanup: () => void}> {
    const base = this.destination.stream.getAudioTracks()[0];
    if (!base) throw Error('Screen Control produced no audio track');
    const holder: Holder = {target, onUnavailable, track: base.clone()};
    this.holders.push(holder);
    try {
      await this.serialized(() => this.ensureLease());
      if (this.stopped || !this.holders.includes(holder)) throw Error('Screen Control speaker audio stopped');
    } catch (error) {
      this.release(holder);
      throw error;
    }
    this.startLoop();
    let released = false;
    return {track: holder.track, cleanup: () => { if (!released) { released = true; this.release(holder); } }};
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.lock.then(operation, operation);
    this.lock = next.catch(() => {});
    return next;
  }

  /** Start the native capture under the first connection that the host still admits. */
  private async ensureLease(exclude?: Holder): Promise<void> {
    if (this.stopped || this.lease) return;
    let lastError: unknown = Error('Screen Control speaker audio unavailable');
    for (const holder of [...this.holders]) {
      if (holder === exclude || this.stopped) continue;
      try {
        const started = await this.invoke('remote-desktop:webrtc-capture-frame',
          {...holder.target, operation:'audio-start'}) as AudioReply;
        if (!started?.success || !started.audioCaptureId)
          throw Error(started?.error || 'Screen Control speaker audio unavailable');
        if (this.stopped || !this.holders.includes(holder)) {
          void this.stopNative({captureId: started.audioCaptureId, holder});
          continue;
        }
        this.lease = {captureId: started.audioCaptureId, holder};
        this.previous = undefined;
        this.nextAt = this.context.currentTime + 0.03;
        return;
      } catch (error) { lastError = error; }
    }
    throw lastError;
  }

  private async stopNative(lease: Lease): Promise<void> {
    await this.invoke('remote-desktop:webrtc-capture-frame',
      {...lease.holder.target, operation:'audio-stop', audioCaptureId:lease.captureId}).catch(() => {});
  }

  /** Close the current lease, then reopen it for another connection. */
  private async handOver(failed?: Holder): Promise<void> {
    const lease = this.lease;
    this.lease = null;
    if (lease) await this.stopNative(lease);
    if (this.stopped || this.holders.length === 0) return;
    try { await this.ensureLease(failed); }
    catch { this.fail(); }
  }

  private release(holder: Holder): void {
    const index = this.holders.indexOf(holder);
    if (index < 0) return;
    this.holders.splice(index, 1);
    holder.track.stop();
    if (this.holders.length === 0) { this.dispose(); return; }
    if (this.lease?.holder === holder) void this.serialized(() => this.handOver());
  }

  private fail(): void {
    const holders = [...this.holders];
    this.dispose();
    for (const holder of holders) {
      try { holder.onUnavailable(); } catch { /* One viewer's callback cannot affect another. */ }
    }
  }

  private dispose(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.onDisposed(this);
    for (const holder of this.holders.splice(0)) holder.track.stop();
    for (const source of this.sources) { try { source.stop(); } catch {} source.disconnect(); }
    this.sources.clear();
    const lease = this.lease;
    this.lease = null;
    if (lease) void this.stopNative(lease);
    void this.context.close().catch(() => {});
  }

  private async pull(lease: Lease): Promise<boolean> {
    const result = await this.invoke('remote-desktop:webrtc-capture-frame',
      {...lease.holder.target, operation:'audio-read', audioCaptureId:lease.captureId}) as AudioReply;
    if (!result?.success) throw Error(result?.error || 'Screen Control audio read failed');
    if (this.lease !== lease) return false;
    const decoded = decodeScreenControlAudioChunk(result.audio, this.previous);
    if (decoded.chunk.frames > 0)
      this.previous = {sequence:decoded.chunk.sequence, timestampUs:decoded.chunk.timestampUs};
    if (this.stopped || !decoded.chunk.frames) return false;
    const buffer = this.context.createBuffer(2, decoded.chunk.frames, 48000);
    for (let channel = 0; channel < 2; channel++) {
      const output = buffer.getChannelData(channel);
      for (let frame = 0; frame < output.length; frame++) output[frame] = decoded.samples[frame * 2 + channel];
    }
    if (this.sources.size >= 32) throw Error('Screen Control audio queue exceeded its bound');
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.destination);
    this.sources.add(source);
    source.onended = () => {this.sources.delete(source); source.disconnect();};
    this.nextAt = Math.max(this.nextAt, this.context.currentTime + 0.01);
    source.start(this.nextAt);
    this.nextAt += buffer.duration;
    return true;
  }

  private startLoop(): void {
    if (this.loopRunning || this.stopped) return;
    this.loopRunning = true;
    const wait = () => new Promise(resolve => window.setTimeout(resolve, 25));
    void (async () => {
      try {
        while (!this.stopped) {
          if (this.context.state !== 'running') throw Error('Screen Control audio context stopped');
          const lease = this.lease;
          if (!lease || this.nextAt - this.context.currentTime > 0.2) { await wait(); continue; }
          let hasSamples = false;
          try {
            hasSamples = await this.pull(lease);
          } catch {
            // A read that raced a hand-over belongs to the old lease; otherwise
            // the owning session ended or the capture broke: move the lease on.
            if (!this.stopped && this.lease === lease) await this.serialized(() => this.handOver(lease.holder));
            continue;
          }
          if (!hasSamples) await wait();
        }
      } catch {
        if (!this.stopped) this.fail();
      } finally {
        this.loopRunning = false;
      }
    })();
  }
}

const sharedAudio = new Map<string, Promise<SharedScreenControlAudio>>();

export async function createScreenControlAudioTrack(
  invoke: Invoke,
  target: Record<string, unknown>,
  onUnavailable: () => void
): Promise<{track: MediaStreamTrack; cleanup: () => void}> {
  if ((target.streamType ?? 'desktop') !== 'desktop')
    throw Error('Screen Control speaker audio supports display targets only');
  const key = String(target.displayId ?? '');
  for (let attempt = 0; attempt < 2; attempt++) {
    let pending = sharedAudio.get(key);
    if (!pending) {
      pending = SharedScreenControlAudio.create(invoke, () => {
        if (sharedAudio.get(key) === pending) sharedAudio.delete(key);
      });
      sharedAudio.set(key, pending);
      pending.catch(() => { if (sharedAudio.get(key) === pending) sharedAudio.delete(key); });
    }
    const source = await pending;
    // A source that was disposed between lookup and use is replaced once.
    if (source.stopped) { if (sharedAudio.get(key) === pending) sharedAudio.delete(key); continue; }
    return await source.acquire(target, onUnavailable);
  }
  throw Error('Screen Control speaker audio unavailable');
}
