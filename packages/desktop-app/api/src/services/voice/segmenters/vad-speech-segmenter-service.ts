import type {
  SegmenterLogFn,
  SpeechSegment,
  SpeechSegmenter,
  SpeechSegmenterState,
} from './speech-segmenter-service';

/**
 * Conservative VAD config with hysteresis for segment-based processing.
 * Key principles:
 * - VAD controls segment boundaries, NOT audio flow (no hard gating)
 * - Include pre-roll and post-roll with each segment
 * - Bias toward false positives (missed speech = worse than extra noise)
 * - Use hysteresis to prevent chatter (different on/off thresholds)
 */
export type VADSpeechSegmenterConfig = {
  speechOnThreshold: number;
  speechOffThreshold: number;
  hangoverFrames: number;
  preRollMs: number;
  postRollMs: number;
  minSegmentMs: number;
  maxSegmentMs: number;
  wakeWordPreRollSeconds: number;
};

/** Default VAD segmenter config (env-overridable). */
export const VAD_SEGMENT_CONFIG: VADSpeechSegmenterConfig = {
  speechOnThreshold: Number(process.env.AGLIT_VAD_SPEECH_ON_THRESHOLD) || 0.006,
  speechOffThreshold: Number(process.env.AGLIT_VAD_SPEECH_OFF_THRESHOLD) || 0.003,
  hangoverFrames: Number(process.env.AGLIT_VAD_HANGOVER_FRAMES) || 10,
  preRollMs: Number(process.env.AGLIT_VAD_PRE_ROLL_MS) || 200,
  postRollMs: Number(process.env.AGLIT_VAD_POST_ROLL_MS) || 300,
  minSegmentMs: Number(process.env.AGLIT_VAD_MIN_SEGMENT_MS) || 300,
  maxSegmentMs: Number(process.env.AGLIT_VAD_MAX_SEGMENT_MS) || 15000,
  wakeWordPreRollSeconds: Number(process.env.AGLIT_WAKE_WORD_PRE_ROLL_S) || 2,
};

export class VADSpeechSegmenterService implements SpeechSegmenter {
  private state: SpeechSegmenterState = 'idle';
  private speechBuffer: Buffer[] = [];
  private preRollBuffer: Buffer[] = [];
  private speechStartTime: number | null = null;
  private hangoverCounter = 0;
  private postRollCounter = 0;

  private readonly frameDurationMs: number;
  private readonly preRollFrames: number;
  private readonly postRollFrames: number;
  private readonly hangoverFrames: number;
  private readonly minSegmentFrames: number;
  private readonly maxSegmentFrames: number;

  private readonly log: SegmenterLogFn;
  private readonly config: VADSpeechSegmenterConfig;
  private readonly sampleRate: number;

  constructor({
    sampleRate = 16000,
    samplesPerFrame = 4096,
    config,
    log,
  }: {
    sampleRate?: number;
    samplesPerFrame?: number;
    config?: Partial<VADSpeechSegmenterConfig>;
    log?: SegmenterLogFn;
  } = {}) {
    this.sampleRate = sampleRate;
    this.config = { ...VAD_SEGMENT_CONFIG, ...(config ?? {}) };
    this.log = log ?? (() => {});
    this.frameDurationMs = (samplesPerFrame / sampleRate) * 1000;
    this.preRollFrames = Math.ceil(this.config.preRollMs / this.frameDurationMs);
    this.postRollFrames = Math.ceil(this.config.postRollMs / this.frameDurationMs);
    this.hangoverFrames = this.config.hangoverFrames;
    this.minSegmentFrames = Math.ceil(this.config.minSegmentMs / this.frameDurationMs);
    this.maxSegmentFrames = Math.ceil(this.config.maxSegmentMs / this.frameDurationMs);
  }

  processFrame(frame: Buffer, energy: number): SpeechSegment | null {
    this.preRollBuffer.push(frame);
    if (this.preRollBuffer.length > this.preRollFrames) {
      this.preRollBuffer.shift();
    }

    const isAboveOnThreshold = energy >= this.config.speechOnThreshold;
    const isAboveOffThreshold = energy >= this.config.speechOffThreshold;

    switch (this.state) {
      case 'idle':
        if (isAboveOnThreshold) {
          this.state = 'speech';
          this.speechStartTime = Date.now();
          this.speechBuffer = [...this.preRollBuffer];
          this.speechBuffer.push(frame);
          this.hangoverCounter = 0;
          this.log(`[VADSegment] Speech started, energy=${energy.toFixed(4)}`);
        }
        break;

      case 'speech':
        this.speechBuffer.push(frame);

        if (isAboveOffThreshold) {
          this.hangoverCounter = 0;
        } else {
          this.hangoverCounter++;
          if (this.hangoverCounter >= this.hangoverFrames) {
            this.state = 'post_speech';
            this.postRollCounter = 0;
            this.log(`[VADSegment] Hangover expired, entering post_speech`);
          }
        }

        if (this.speechBuffer.length >= this.maxSegmentFrames) {
          this.log(`[VADSegment] Max duration reached, forced flush`);
          return this.emitSegment(true);
        }
        break;

      case 'post_speech':
        this.speechBuffer.push(frame);
        this.postRollCounter++;

        if (isAboveOnThreshold) {
          this.state = 'speech';
          this.hangoverCounter = 0;
          this.log(`[VADSegment] Speech resumed during post-roll`);
        } else if (this.postRollCounter >= this.postRollFrames) {
          return this.emitSegment(false);
        }
        break;
    }

    return null;
  }

  forceEmit(): SpeechSegment | null {
    if (this.speechBuffer.length === 0) return null;
    return this.emitSegment(true);
  }

  reset(): void {
    this.state = 'idle';
    this.speechBuffer = [];
    this.speechStartTime = null;
    this.hangoverCounter = 0;
    this.postRollCounter = 0;
  }

  isSpeaking(): boolean {
    return this.state === 'speech' || this.state === 'post_speech';
  }

  getState(): SpeechSegmenterState {
    return this.state;
  }

  getSpeechDurationMs(): number {
    if (!this.speechStartTime) return 0;
    return Date.now() - this.speechStartTime;
  }

  private emitSegment(forcedFlush: boolean): SpeechSegment | null {
    if (this.speechBuffer.length < this.minSegmentFrames) {
      this.log(`[VADSegment] Segment too short (${this.speechBuffer.length} frames), discarding`);
      this.reset();
      return null;
    }

    const segment = Buffer.concat(this.speechBuffer);
    const durationMs = (segment.length / 2 / this.sampleRate) * 1000;

    this.log(`[VADSegment] Emitting segment: ${durationMs.toFixed(0)}ms, forcedFlush=${forcedFlush}`);
    this.reset();

    return {
      segment,
      durationMs,
      forcedFlush,
    };
  }
}
