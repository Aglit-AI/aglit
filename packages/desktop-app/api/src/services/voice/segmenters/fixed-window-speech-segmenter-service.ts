import type {
  SegmenterLogFn,
  SpeechSegment,
  SpeechSegmenter,
  SpeechSegmenterState,
} from './speech-segmenter-service';

export type FixedWindowSegmenterConfig = {
  windowMs: number;
  minEnergy?: number;
};

export class FixedWindowSpeechSegmenterService implements SpeechSegmenter {
  private state: SpeechSegmenterState = 'idle';
  private buffer: Buffer[] = [];
  private bufferStartTime: number | null = null;
  private readonly frameDurationMs: number;
  private readonly log: SegmenterLogFn;
  private readonly config: FixedWindowSegmenterConfig;
  private readonly sampleRate: number;

  constructor({
    sampleRate = 16000,
    samplesPerFrame = 4096,
    config,
    log,
  }: {
    sampleRate?: number;
    samplesPerFrame?: number;
    config?: FixedWindowSegmenterConfig;
    log?: SegmenterLogFn;
  } = {}) {
    this.sampleRate = sampleRate;
    this.frameDurationMs = (samplesPerFrame / sampleRate) * 1000;
    this.config = config ?? { windowMs: 2000 };
    this.log = log ?? (() => {});
  }

  processFrame(frame: Buffer, energy: number): SpeechSegment | null {
    if (this.state === 'idle') {
      this.state = 'speech';
      this.bufferStartTime = Date.now();
    }

    this.buffer.push(frame);

    if (typeof this.config.minEnergy === 'number' && energy < this.config.minEnergy) {
      return null;
    }

    const durationMs = this.buffer.length * this.frameDurationMs;
    if (durationMs < this.config.windowMs) {
      return null;
    }

    return this.emitSegment(false);
  }

  forceEmit(): SpeechSegment | null {
    if (this.buffer.length === 0) return null;
    return this.emitSegment(true);
  }

  reset(): void {
    this.state = 'idle';
    this.buffer = [];
    this.bufferStartTime = null;
  }

  isSpeaking(): boolean {
    return this.state !== 'idle';
  }

  getState(): SpeechSegmenterState {
    return this.state;
  }

  getSpeechDurationMs(): number {
    if (!this.bufferStartTime) return 0;
    return Date.now() - this.bufferStartTime;
  }

  private emitSegment(forcedFlush: boolean): SpeechSegment {
    const segment = Buffer.concat(this.buffer);
    const durationMs = (segment.length / 2 / this.sampleRate) * 1000;
    this.log(`[FixedWindow] Emitting segment: ${durationMs.toFixed(0)}ms`);
    this.reset();
    return { segment, durationMs, forcedFlush };
  }
}
