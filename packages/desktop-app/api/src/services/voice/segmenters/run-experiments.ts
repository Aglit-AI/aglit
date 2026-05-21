import 'reflect-metadata';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  FixedWindowSpeechSegmenterService,
  VADSpeechSegmenterService,
  runExperimentsOnPcm,
  type ExperimentDefinition,
} from './index';
import {
  filterGibberish,
  voiceSTTService,
  type TranscribeAudioOptions,
} from '../voice-stt-service';

type WavClip = {
  path: string;
  mtimeMs: number;
};

function wavToPcm(wavPath: string): Buffer {
  const wavData = fs.readFileSync(wavPath);
  if (wavData.length < 44) {
    throw new Error('WAV file too short');
  }
  const riffId = wavData.toString('ascii', 0, 4);
  const waveId = wavData.toString('ascii', 8, 12);
  if (riffId !== 'RIFF' || waveId !== 'WAVE') {
    throw new Error('Invalid WAV file format');
  }
  let offset = 12;
  let dataOffset = 0;
  let dataSize = 0;
  while (offset + 8 <= wavData.length) {
    const chunkId = wavData.toString('ascii', offset, offset + 4);
    const chunkSize = wavData.readUInt32LE(offset + 4);
    if (chunkId === 'data') {
      dataOffset = offset + 8;
      dataSize = chunkSize;
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }
  if (!dataOffset || !dataSize) {
    throw new Error('Could not find data chunk in WAV file');
  }
  return wavData.subarray(dataOffset, dataOffset + dataSize);
}

function getRecentRollingClips(limit: number): WavClip[] {
  const baseDir = process.env.AGLIT_USER_DATA_PATH
    ? process.env.AGLIT_USER_DATA_PATH.replace(/^~\//, `${os.homedir()}/`)
    : path.join(os.homedir(), '.aglit-ai-dev');
  const debugDir = path.join(baseDir, 'logs', 'voice-debug');
  if (!fs.existsSync(debugDir)) {
    throw new Error(`Voice debug directory not found: ${debugDir}`);
  }
  return fs
    .readdirSync(debugDir)
    .filter(file => file.startsWith('rolling-voice-') && file.endsWith('.wav'))
    .map(file => {
      const clipPath = path.join(debugDir, file);
      const stat = fs.statSync(clipPath);
      return { path: clipPath, mtimeMs: stat.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, limit);
}

async function transcribeSegment(pcm: Buffer): Promise<{ text: string; gibberish: boolean }> {
  const options: TranscribeAudioOptions = {
    model: 'ink-whisper',
    language: 'en',
    skipConfidenceFilter: false,
  };
  const result = await voiceSTTService.transcribe(pcm, options);
  const text = result.text?.trim() ?? '';
  const gibberish =
    text.length > 0 ? filterGibberish(text).isGibberish : result.error ? true : false;
  return { text, gibberish };
}

async function run(): Promise<void> {
  const clips = getRecentRollingClips(2);
  if (clips.length === 0) {
    console.log('No rolling clips found.');
    return;
  }

  const experiments: ExperimentDefinition[] = [
    {
      id: 'vad-default',
      label: 'VAD default + merge 600ms',
      mergeWindowMs: 600,
      createSegmenter: ({ sampleRate, samplesPerFrame }) =>
        new VADSpeechSegmenterService({ sampleRate, samplesPerFrame }),
    },
    {
      id: 'vad-longer',
      label: 'VAD longer post-roll + merge 1200ms',
      mergeWindowMs: 1200,
      createSegmenter: ({ sampleRate, samplesPerFrame }) =>
        new VADSpeechSegmenterService({
          sampleRate,
          samplesPerFrame,
          config: {
            postRollMs: 600,
            hangoverFrames: 14,
            minSegmentMs: 350,
          },
        }),
    },
    {
      id: 'fixed-2000',
      label: 'Fixed window 2s',
      createSegmenter: ({ sampleRate, samplesPerFrame }) =>
        new FixedWindowSpeechSegmenterService({
          sampleRate,
          samplesPerFrame,
          config: { windowMs: 2000 },
        }),
    },
  ];

  for (const clip of clips) {
    console.log(`\n=== Clip: ${path.basename(clip.path)} ===`);
    const pcm = wavToPcm(clip.path);
    const results = runExperimentsOnPcm(
      { pcm, sampleRate: 16000, samplesPerFrame: 1024 },
      experiments
    );

    for (const result of results) {
      console.log(
        `\n[${result.label}] segments=${result.segments.length}, merged=${result.mergedSegments.length}`
      );
      const targetSegments = result.mergedSegments.slice(0, 2);
      for (const [index, segment] of targetSegments.entries()) {
        const { text, gibberish } = await transcribeSegment(segment.segment);
        console.log(
          `  - Segment ${index + 1} (${segment.durationMs.toFixed(0)}ms): "${text}"${gibberish ? ' (gibberish?)' : ''}`
        );
      }
    }
  }
}

run().catch(error => {
  console.error('Experiment runner failed:', error);
  process.exitCode = 1;
});
