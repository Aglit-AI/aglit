/// <reference types="jest" />
/** @jest-environment node */

jest.mock('./cartesia-speech-service', () => ({
  CARTESIA_STT_MODEL: 'ink-whisper',
  prewarmCartesiaSpeech: jest.fn(),
  transcribeWithCartesia: jest.fn(),
}));

jest.mock('../noise-suppression-bridge', () => ({
  enhanceAudio: jest.fn(),
  isNoiseSuppressionAvailable: jest.fn(() => false),
  isNoiseSuppressionEnabled: jest.fn(() => false),
  prewarmNoiseSuppression: jest.fn(),
  stopNoiseSuppression: jest.fn(),
}));

jest.mock('../tool/first-party-providers/system/tools/custom-stt-bridge', () => ({
  endpointSupportsSTT: jest.fn(() => false),
  findCustomEndpoint: jest.fn(),
  transcribeWithCustomEndpoint: jest.fn(),
}));

jest.mock('./voice-intent-classifier', () => ({
  checkCompleteness: jest.fn(() => 'complete'),
}));

import { calculateSpeechActivity, VAD_CONFIG } from './voice-stt-service';

function pcmFromSamples(samples: number[]): Buffer {
  const buffer = Buffer.alloc(samples.length * VAD_CONFIG.bytesPerSample);
  samples.forEach((sample, index) => {
    const clamped = Math.max(-1, Math.min(1, sample));
    buffer.writeInt16LE(Math.round(clamped * 32767), index * VAD_CONFIG.bytesPerSample);
  });
  return buffer;
}

function tone(durationMs: number, amplitude: number): Buffer {
  const samples = Math.round((VAD_CONFIG.sampleRate * durationMs) / 1000);
  const values = Array.from({ length: samples }, (_, index) => {
    return Math.sin((index / VAD_CONFIG.sampleRate) * Math.PI * 2 * 220) * amplitude;
  });
  return pcmFromSamples(values);
}

describe('calculateSpeechActivity', () => {
  it('rejects digital silence', () => {
    const samples = Math.round(VAD_CONFIG.sampleRate * 1);
    const activity = calculateSpeechActivity(Buffer.alloc(samples * VAD_CONFIG.bytesPerSample));

    expect(activity.isLikelySpeech).toBe(false);
    expect(activity.activeMs).toBe(0);
    expect(activity.peakEnergy).toBe(0);
  });

  it('rejects sparse short spikes that can trigger hallucinated STT', () => {
    const silence = Buffer.alloc(
      Math.round(VAD_CONFIG.sampleRate * 0.8) * VAD_CONFIG.bytesPerSample
    );
    const click = tone(40, 0.05);
    const activity = calculateSpeechActivity(Buffer.concat([silence, click, silence]));

    expect(activity.isLikelySpeech).toBe(false);
    expect(activity.activeMs).toBeLessThan(180);
    expect(activity.peakEnergy).toBeGreaterThan(0);
  });

  it('rejects short low-context bursts that Cartesia can hallucinate as speech', () => {
    const trailingSilence = Buffer.alloc(
      Math.round(VAD_CONFIG.sampleRate * 0.112) * VAD_CONFIG.bytesPerSample
    );
    const activity = calculateSpeechActivity(Buffer.concat([tone(400, 0.05), trailingSilence]));

    expect(activity.isLikelySpeech).toBe(false);
    expect(activity.activeMs).toBeLessThan(450);
  });

  it('accepts sustained speech-like audio', () => {
    const activity = calculateSpeechActivity(tone(700, 0.05));

    expect(activity.isLikelySpeech).toBe(true);
    expect(activity.activeMs).toBeGreaterThanOrEqual(650);
  });
});
