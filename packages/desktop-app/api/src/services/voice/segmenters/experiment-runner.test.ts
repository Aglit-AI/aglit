/// <reference types="jest" />
/**
 * experiment-runner.test.ts
 *
 * Unit tests for offline segment experiment runner.
 */

import {
  FixedWindowSpeechSegmenterService,
  VADSpeechSegmenterService,
  runExperimentsOnPcm,
} from './index';

type PcmSection = {
  durationMs: number;
  amplitude: number;
};

function buildPcm({
  sampleRate,
  sections,
  frequency = 220,
}: {
  sampleRate: number;
  sections: PcmSection[];
  frequency?: number;
}): Buffer {
  const samples: number[] = [];
  let phase = 0;
  const phaseInc = (2 * Math.PI * frequency) / sampleRate;

  for (const section of sections) {
    const count = Math.floor((sampleRate * section.durationMs) / 1000);
    for (let i = 0; i < count; i += 1) {
      const value =
        section.amplitude <= 0 ? 0 : Math.sin(phase) * Math.min(section.amplitude, 1);
      phase += phaseInc;
      const sample = Math.max(-1, Math.min(1, value));
      samples.push(Math.round(sample * 32767));
    }
  }

  const buffer = Buffer.alloc(samples.length * 2);
  samples.forEach((sample, idx) => {
    buffer.writeInt16LE(sample, idx * 2);
  });
  return buffer;
}

describe('Experiment runner', () => {
  it('merges close speech segments for VAD vs fixed window baseline', () => {
    const sampleRate = 16000;
    const pcm = buildPcm({
      sampleRate,
      sections: [
        { durationMs: 1000, amplitude: 0.6 },
        { durationMs: 200, amplitude: 0 },
        { durationMs: 1000, amplitude: 0.6 },
      ],
    });

    const results = runExperimentsOnPcm(
      { pcm, sampleRate, samplesPerFrame: 1024 },
      [
        {
          id: 'vad-merge',
          label: 'VAD (merge)',
          mergeWindowMs: 300,
          createSegmenter: ({ sampleRate: sr, samplesPerFrame }) =>
            new VADSpeechSegmenterService({
              sampleRate: sr,
              samplesPerFrame,
              config: {
                speechOnThreshold: 0.004,
                speechOffThreshold: 0.002,
                hangoverFrames: 0,
                preRollMs: 0,
                postRollMs: 100,
                minSegmentMs: 200,
                maxSegmentMs: 10000,
                wakeWordPreRollSeconds: 1,
              },
            }),
        },
        {
          id: 'fixed-window',
          label: 'Fixed window',
          createSegmenter: ({ sampleRate: sr, samplesPerFrame }) =>
            new FixedWindowSpeechSegmenterService({
              sampleRate: sr,
              samplesPerFrame,
              config: { windowMs: 500 },
            }),
        },
      ]
    );

    const vad = results.find(result => result.id === 'vad-merge');
    const fixed = results.find(result => result.id === 'fixed-window');

    expect(vad).toBeDefined();
    expect(fixed).toBeDefined();
    expect(vad?.mergedSegments.length).toBe(1);
    expect(fixed?.segments.length).toBeGreaterThan(vad?.segments.length ?? 0);
  });
});
