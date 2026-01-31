/// <reference types="jest" />
/**
 * Windows E2E test for desktop recording + transcription.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - ffmpeg/ffprobe available in PATH
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/desktop-recording-transcription.windows.e2e.test.ts --runInBand
 */

import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';

import { TestHarness } from '@aglit-ai/testing';
import { PathManager } from '../../../../../utils/path-manager';

const execFileAsync = promisify(execFile);
const TEST_TIMEOUT_MS = 180000;
const DESCRIBE = process.platform === 'win32' ? describe : describe.skip;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const hasBinary = async (bin: string): Promise<boolean> => {
  try {
    await execFileAsync(bin, ['-version']);
    return true;
  } catch {
    return false;
  }
};

const VIDEO_URLS = [
  'https://archive.org/download/ElephantsDream/ed_1024_512kb.mp4',
  'https://archive.org/download/ElephantsDream/ed_1024_1024kb.mp4',
];

const pickRandomVideoUrl = (): string => VIDEO_URLS[Math.floor(Math.random() * VIDEO_URLS.length)];

const openVideo = async (url: string): Promise<void> => {
  await execFileAsync('cmd', ['/c', 'start', '', url]);
};

const speakTestPhrase = async (text: string): Promise<void> => {
  await execFileAsync('powershell', [
    '-NoProfile',
    '-Command',
    `Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak('${text.replace(
      /'/g,
      "''"
    )}')`,
  ]);
};

const findLatestRecording = async (sessionDir: string): Promise<string | null> => {
  try {
    const files = await fs.promises.readdir(sessionDir);
    const mp4s = files.filter(file => file.toLowerCase().endsWith('.mp4'));
    if (mp4s.length === 0) {
      return null;
    }
    const stats = await Promise.all(
      mp4s.map(async file => ({
        file,
        stat: await fs.promises.stat(path.join(sessionDir, file)),
      }))
    );
    const latest = stats.sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)[0];
    return path.join(sessionDir, latest.file);
  } catch {
    return null;
  }
};

DESCRIBE('Desktop recording + transcription (Windows)', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;
  let ffmpegAvailable = false;
  let ffprobeAvailable = false;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    if (process.platform !== 'win32') {
      return;
    }

    ffmpegAvailable = await hasBinary('ffmpeg');
    ffprobeAvailable = await hasBinary('ffprobe');
    if (!ffmpegAvailable || !ffprobeAvailable) {
      console.log('⚠️ ffmpeg/ffprobe not available - skipping transcription e2e');
      return;
    }

    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - start with pnpm run dev');
      return;
    }

    const agent = await harness.createTestAgent({
      id: 'desktop-recording-transcription-windows-e2e',
      name: 'Desktop Recording + Transcription Windows E2E',
      shortDescription: 'Windows recording + transcription test agent',
      provider: 'claude',
      toolIds: ['p1_desktop', 'p1_office'],
      systemPrompt: 'You are a test agent for Windows recording + transcription.',
    });
    agentId = agent.id;
  }, 30000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'records system audio and transcribes it',
    async () => {
      if (process.platform !== 'win32') return;
      if (!ffmpegAvailable || !ffprobeAvailable) return;
      if (!serverAvailable || !agentId) return;

      const sessionId = `desktop-recording-transcription-${Date.now().toString(36)}`;
      const videoUrl = pickRandomVideoUrl();
      await openVideo(videoUrl);

      await sleep(1500);

      const startResult = await harness.executeTool(
        'p1_desktop',
        { action: 'start_recording', display: 1 },
        agentId,
        { sessionId, timeout: 20000 }
      );

      expect(startResult.success).toBe(true);

      await sleep(1500);
      await speakTestPhrase('This is a transcription test from Aglit AI.');
      await sleep(1500);

      const stopResult = await harness.executeTool(
        'p1_desktop',
        { action: 'stop_recording' },
        agentId,
        { sessionId, timeout: 30000 }
      );

      expect(stopResult.success).toBe(true);

      const sessionDir = path.join(
        PathManager.getUserDataPath(),
        'agents',
        agentId,
        'sessions',
        sessionId,
        'desktop'
      );
      const recordingPath = await findLatestRecording(sessionDir);
      expect(typeof recordingPath).toBe('string');
      if (!recordingPath) {
        return;
      }

      const audioCheck = await execFileAsync('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'a:0',
        '-show_entries',
        'stream=codec_type',
        '-of',
        'default=nw=1:nk=1',
        recordingPath,
      ]);
      expect(audioCheck.stdout.trim().length).toBeGreaterThan(0);

      const wavPath = path.join(sessionDir, `audio-${Date.now().toString(36)}.wav`);
      await execFileAsync('ffmpeg', [
        '-y',
        '-i',
        recordingPath,
        '-vn',
        '-ac',
        '1',
        '-ar',
        '16000',
        wavPath,
      ]);

      const transcribeResult = await harness.executeTool(
        'p1_office',
        {
          tool: 'transcribe',
          action: 'file',
          audio_path: wavPath,
          model: 'base',
          language: 'en',
          diarize: false,
        },
        agentId,
        { sessionId, timeout: 120000 }
      );

      expect(transcribeResult.success).toBe(true);
      const transcript =
        transcribeResult.rawResult?._meta?.result?.text ??
        transcribeResult.rawResult?.result?.text ??
        '';
      expect(transcript.trim().length).toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS
  );
});
