import { calculateEnergy } from '../voice-stt-service';
import type { SpeechSegment, SpeechSegmenter } from './speech-segmenter-service';

export type SegmentSpan = SpeechSegment & {
  startMs: number;
  endMs: number;
};

export type ExperimentDefinition = {
  id: string;
  label: string;
  mergeWindowMs?: number;
  createSegmenter: (options: { sampleRate: number; samplesPerFrame: number }) => SpeechSegmenter;
};

export type ExperimentResult = {
  id: string;
  label: string;
  segments: SegmentSpan[];
  mergedSegments: SegmentSpan[];
};

export type ExperimentInput = {
  pcm: Buffer;
  sampleRate: number;
  samplesPerFrame?: number;
};

const DEFAULT_SAMPLES_PER_FRAME = 4096;

export function runExperimentsOnPcm(
  input: ExperimentInput,
  experiments: ExperimentDefinition[]
): ExperimentResult[] {
  return experiments.map(experiment => runExperimentOnPcm(input, experiment));
}

export function runExperimentOnPcm(
  input: ExperimentInput,
  experiment: ExperimentDefinition
): ExperimentResult {
  const samplesPerFrame = input.samplesPerFrame ?? DEFAULT_SAMPLES_PER_FRAME;
  const segmenter = experiment.createSegmenter({
    sampleRate: input.sampleRate,
    samplesPerFrame,
  });
  const segments = segmentPcm({
    pcm: input.pcm,
    sampleRate: input.sampleRate,
    samplesPerFrame,
    segmenter,
  });
  const mergedSegments = mergeSegments(segments, experiment.mergeWindowMs ?? 0);
  return {
    id: experiment.id,
    label: experiment.label,
    segments,
    mergedSegments,
  };
}

export function segmentPcm({
  pcm,
  sampleRate,
  samplesPerFrame,
  segmenter,
}: ExperimentInput & { segmenter: SpeechSegmenter }): SegmentSpan[] {
  const resolvedSamplesPerFrame = samplesPerFrame ?? DEFAULT_SAMPLES_PER_FRAME;
  const frameBytes = resolvedSamplesPerFrame * 2;
  const frameDurationMs = (resolvedSamplesPerFrame / sampleRate) * 1000;
  const segments: SegmentSpan[] = [];

  let frameIndex = 0;
  for (let offset = 0; offset + frameBytes <= pcm.length; offset += frameBytes) {
    const frame = pcm.subarray(offset, offset + frameBytes);
    const energy = calculateEnergy(frame);
    const result = segmenter.processFrame(frame, energy);
    if (result) {
      const endMs = (frameIndex + 1) * frameDurationMs;
      const startMs = Math.max(0, endMs - result.durationMs);
      segments.push({
        ...result,
        startMs,
        endMs,
      });
    }
    frameIndex += 1;
  }

  const forced = segmenter.forceEmit();
  if (forced) {
    const endMs = frameIndex * frameDurationMs;
    const startMs = Math.max(0, endMs - forced.durationMs);
    segments.push({
      ...forced,
      startMs,
      endMs,
    });
  }

  return segments;
}

export function mergeSegments(segments: SegmentSpan[], mergeWindowMs: number): SegmentSpan[] {
  if (mergeWindowMs <= 0 || segments.length <= 1) {
    return segments.slice();
  }

  const sorted = [...segments].sort((a, b) => a.startMs - b.startMs);
  const merged: SegmentSpan[] = [];
  for (const segment of sorted) {
    const prev = merged[merged.length - 1];
    if (!prev) {
      merged.push({ ...segment });
      continue;
    }
    const gap = segment.startMs - prev.endMs;
    if (gap <= mergeWindowMs) {
      const endMs = Math.max(prev.endMs, segment.endMs);
      const durationMs = endMs - prev.startMs;
      merged[merged.length - 1] = {
        ...prev,
        endMs,
        durationMs,
        forcedFlush: prev.forcedFlush || segment.forcedFlush,
      };
      continue;
    }
    merged.push({ ...segment });
  }

  return merged;
}
