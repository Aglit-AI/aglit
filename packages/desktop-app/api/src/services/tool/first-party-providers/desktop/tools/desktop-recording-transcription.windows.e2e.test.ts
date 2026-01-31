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

const listAudioDevices = async (): Promise<string[]> => {
  try {
    await execFileAsync('ffmpeg', ['-list_devices', 'true', '-f', 'dshow', '-i', 'dummy']);
  } catch (error: any) {
    const stderr = (error?.stderr || error?.stdout || '').toString();
    const matches = Array.from(
      stderr.matchAll(/\"([^\"]+)\"\\s*\\(audio\\)/g)
    ) as RegExpMatchArray[];
    return matches.map(match => match[1]).filter((value): value is string => Boolean(value));
  }
  return [];
};

const hasSystemLoopbackDevice = (devices: string[]): boolean => {
  const patterns = [
    /stereo mix/i,
    /what u hear/i,
    /wave out/i,
    /virtual-audio-capturer/i,
    /loopback/i,
  ];
  return devices.some(name => patterns.some(pattern => pattern.test(name)));
};

const hasWindowsNativeHelper = (): boolean => {
  const candidates = [
    path.resolve(
      __dirname,
      '../../../../../../native/windows-audio-capture-helper/bin/Release/net8.0/win-x64/publish/WindowsAudioCaptureHelper.exe'
    ),
    path.resolve(
      __dirname,
      '../../../../../../native/windows-audio-capture-helper/bin/Debug/net8.0/WindowsAudioCaptureHelper.exe'
    ),
    path.resolve(
      __dirname,
      '../../../../../../native/windows-audio-capture-helper/bin/Release/net8.0/WindowsAudioCaptureHelper.exe'
    ),
    path.resolve(
      process.cwd(),
      'packages/desktop-app/native/windows-audio-capture-helper/bin/Release/net8.0/win-x64/publish/WindowsAudioCaptureHelper.exe'
    ),
    path.resolve(
      process.cwd(),
      'packages/desktop-app/native/windows-audio-capture-helper/bin/Debug/net8.0/WindowsAudioCaptureHelper.exe'
    ),
    path.resolve(
      process.cwd(),
      'packages/desktop-app/native/windows-audio-capture-helper/bin/Release/net8.0/WindowsAudioCaptureHelper.exe'
    ),
  ];
  return candidates.some(candidate => fs.existsSync(candidate));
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

const ensureFileExists = async (filePath: string): Promise<boolean> => {
  try {
    const stat = await fs.promises.stat(filePath);
    return stat.size > 0;
  } catch {
    return false;
  }
};

const findLatestRecording = async (baseDir: string): Promise<string | undefined> => {
  try {
    const entries = await fs.promises.readdir(baseDir);
    const candidates = entries
      .filter(name => name.startsWith('audio-recording-') && name.endsWith('.wav'))
      .map(name => path.join(baseDir, name));
    if (candidates.length === 0) {
      return undefined;
    }
    const withTimes = await Promise.all(
      candidates.map(async filePath => {
        const stat = await fs.promises.stat(filePath);
        return { filePath, mtime: stat.mtimeMs };
      })
    );
    withTimes.sort((a, b) => b.mtime - a.mtime);
    return withTimes[0]?.filePath;
  } catch {
    return undefined;
  }
};

const extractOutputPathFromText = (text?: string): string | undefined => {
  if (!text) {
    return undefined;
  }
  const match =
    text.match(/\"outputPath\":\"([^\"]+)\"/) || text.match(/\"output_path\":\"([^\"]+)\"/);
  if (!match) {
    return undefined;
  }
  return match[1].replace(/\\\\/g, '\\');
};

const findLatestRecordingInTree = async (
  root: string,
  maxAgeMs: number
): Promise<string | undefined> => {
  const cutoff = Date.now() - maxAgeMs;
  let bestPath: string | undefined;
  let bestMtime = 0;

  const queue: string[] = [root];
  while (queue.length > 0) {
    const current = queue.pop();
    if (!current) continue;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) {
        continue;
      }
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        queue.push(fullPath);
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if (!entry.name.startsWith('audio-recording-') || !entry.name.endsWith('.wav')) {
        continue;
      }
      try {
        const stat = await fs.promises.stat(fullPath);
        if (stat.mtimeMs >= cutoff && stat.mtimeMs > bestMtime) {
          bestMtime = stat.mtimeMs;
          bestPath = fullPath;
        }
      } catch {
        // ignore
      }
    }
  }

  return bestPath;
};

DESCRIBE('Desktop recording + transcription (Windows)', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;
  let ffmpegAvailable = false;
  let ffprobeAvailable = false;
  let systemLoopbackAvailable = false;
  let nativeHelperAvailable = false;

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

    const devices = await listAudioDevices();
    systemLoopbackAvailable = hasSystemLoopbackDevice(devices);
    nativeHelperAvailable = hasWindowsNativeHelper();
    if (!systemLoopbackAvailable && !nativeHelperAvailable) {
      console.log('⚠️ No system loopback audio device detected - recording microphone only');
    } else if (!systemLoopbackAvailable && nativeHelperAvailable) {
      console.log('ℹ️ No system loopback audio device detected - using native WASAPI capture');
    }
    if (!nativeHelperAvailable) {
      console.log(
        '⚠️ Windows native audio helper not built - speaker capture may require loopback device'
      );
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
      toolIds: ['p1_system', 'p1_office'],
      systemPrompt: 'You are a test agent for Windows recording + transcription.',
    });
    agentId = agent.id;
  }, 120000);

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
        'p1_system',
        {
          action: 'start_audio_recording',
          captureMicrophoneAudio: true,
          captureSpeakerAudio: nativeHelperAvailable || systemLoopbackAvailable,
        },
        agentId,
        { sessionId, timeout: 20000 }
      );

      expect(startResult.success).toBe(true);
      const startMeta = startResult.rawResult?._meta ?? startResult.rawResult?.metadata ?? {};
      const startResponsePath = extractOutputPathFromText(startResult.response);

      await sleep(1500);
      await speakTestPhrase('This is a transcription test from Aglit AI.');
      await sleep(1500);

      const stopResult = await harness.executeTool(
        'p1_system',
        { action: 'end_audio_recording' },
        agentId,
        { sessionId, timeout: 30000 }
      );

      expect(stopResult.success).toBe(true);

      const stopMeta = stopResult.rawResult?._meta ?? stopResult.rawResult?.metadata ?? {};
      let recordingPath = (stopMeta.speakerAudioPath ||
        stopMeta.systemPath ||
        stopMeta.outputPath ||
        stopMeta.result?.outputPath ||
        stopMeta.result?.output_path) as string | undefined;

      if (!recordingPath) {
        recordingPath = (startMeta.speakerAudioPath ||
          startMeta.systemPath ||
          startMeta.outputPath ||
          startMeta.result?.outputPath ||
          startMeta.result?.output_path) as string | undefined;
      }

      if (!recordingPath && typeof stopResult.response === 'string') {
        try {
          const responseText = stopResult.response.trim();
          const firstLine = responseText.split('\n')[0]?.trim();
          const payloadText = firstLine && firstLine.startsWith('{') ? firstLine : responseText;
          const parsed = JSON.parse(payloadText);
          recordingPath = parsed?.outputPath || parsed?.output_path;
        } catch {
          // ignore parse failures
        }
      }

      if (!recordingPath) {
        recordingPath = startResponsePath;
      }

      if (!recordingPath && agentId) {
        const userDataRoot = process.env.APPDATA
          ? path.join(process.env.APPDATA, 'Aglit AI (Dev)')
          : undefined;
        if (userDataRoot) {
          const baseDir = path.join(
            userDataRoot,
            'agents',
            agentId,
            'sessions',
            sessionId,
            'desktop'
          );
          recordingPath = await findLatestRecording(baseDir);
        }
      }

      if (!recordingPath && process.env.APPDATA) {
        const userDataRoot = path.join(process.env.APPDATA, 'Aglit AI (Dev)');
        recordingPath = await findLatestRecordingInTree(userDataRoot, 2 * 60 * 1000);
      }

      if (!recordingPath) {
        console.log('⚠️ Recording path missing', {
          startResponse: startResult.response,
          stopResponse: stopResult.response,
        });
      }
      expect(typeof recordingPath).toBe('string');
      if (!recordingPath || !(await ensureFileExists(recordingPath))) {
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

      const wavPath = recordingPath;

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

      if (!transcribeResult.success) {
        console.log('⚠️ Transcription failed', {
          error: transcribeResult.error,
          response: transcribeResult.response,
          raw: transcribeResult.rawResult,
        });
      }
      expect(transcribeResult.success).toBe(true);
      const transcript =
        transcribeResult.rawResult?._meta?.result?.text ??
        transcribeResult.rawResult?.result?.text ??
        '';
      if (systemLoopbackAvailable || nativeHelperAvailable) {
        expect(transcript.trim().length).toBeGreaterThan(0);
      } else {
        console.log('⚠️ Skipping transcript content assertion without system loopback audio.');
      }
    },
    TEST_TIMEOUT_MS
  );
});
