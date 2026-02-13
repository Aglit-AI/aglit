/// <reference types="jest" />
/** @jest-environment node */

import { shouldEmitWakeWordSignal, shouldRecordLearningFrameSignature } from './voice-dedupe-utils';

describe('voice dedupe utils', () => {
  it('suppresses duplicate wake-word signals within dedupe window', () => {
    const signals = new Map<string, { signature: string; timestamp: number }>();
    const now = 1000;

    const first = shouldEmitWakeWordSignal(signals, 'session-1', 'lucas|open settings', now);
    const duplicate = shouldEmitWakeWordSignal(
      signals,
      'session-1',
      'lucas|open settings',
      now + 1500
    );
    const newSignature = shouldEmitWakeWordSignal(
      signals,
      'session-1',
      'lucas|open camera',
      now + 2000
    );
    const outsideWindow = shouldEmitWakeWordSignal(
      signals,
      'session-1',
      'lucas|open settings',
      now + 6000
    );

    expect(first).toBe(true);
    expect(duplicate).toBe(false);
    expect(newSignature).toBe(true);
    expect(outsideWindow).toBe(true);
  });

  it('suppresses duplicate learning frame signatures within dedupe window', () => {
    const signatures = new Map<string, number>();
    const signature = 'session-1|/tmp/clip.wav|hello world';
    const now = 5000;

    const first = shouldRecordLearningFrameSignature(signatures, signature, now);
    const duplicate = shouldRecordLearningFrameSignature(signatures, signature, now + 2000);
    const outsideWindow = shouldRecordLearningFrameSignature(signatures, signature, now + 31_000);

    expect(first).toBe(true);
    expect(duplicate).toBe(false);
    expect(outsideWindow).toBe(true);
  });
});
