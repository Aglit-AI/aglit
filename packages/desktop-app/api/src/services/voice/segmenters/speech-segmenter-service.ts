export type SpeechSegment = {
  segment: Buffer;
  durationMs: number;
  forcedFlush: boolean;
};

export type SpeechSegmenterState = 'idle' | 'speech' | 'post_speech';

export type SegmenterLogFn = (message: string) => void;

export interface SpeechSegmenter {
  processFrame(frame: Buffer, energy: number): SpeechSegment | null;
  forceEmit(): SpeechSegment | null;
  reset(): void;
  isSpeaking(): boolean;
  getState(): SpeechSegmenterState;
  getSpeechDurationMs(): number;
}
