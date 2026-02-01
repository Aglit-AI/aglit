/// <reference types="jest" />

import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import { TestHarness } from '@aglit-ai/testing';

import { PathManager } from '../../../utils/path-manager';

const TEST_VIDEO_NAME = `aglit-gemini-video-${Date.now().toString(36)}.mp4`;
const VIDEO_SIZE = '160x120';
const VIDEO_DURATION_SECONDS = 0.5;
const GEMINI_MODEL = process.env.GEMINI_VIDEO_MODEL ?? 'gemini-3-flash-preview';
const BOOTSTRAP_TIMEOUT_MS = 240000;
const ANALYSIS_TIMEOUT_MS = 300000;

const looksLikeBase64 = (text: string): boolean => {
  const normalized = text.replace(/\s+/g, '');
  if (normalized.length < 200) {
    return false;
  }
  if (/^data:video\/[a-z0-9.+-]+;base64,/i.test(normalized)) {
    return true;
  }
  return /^[a-z0-9+/]+=*$/i.test(normalized) && normalized.length % 4 === 0;
};

const createTestVideo = async (outputPath: string): Promise<boolean> => {
  return await new Promise(resolve => {
    const ffmpeg = spawn(
      'ffmpeg',
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `color=c=red:s=${VIDEO_SIZE}:d=${VIDEO_DURATION_SECONDS}`,
        '-c:v',
        'libx264',
        '-r',
        '1',
        '-t',
        String(VIDEO_DURATION_SECONDS),
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        outputPath,
      ],
      { stdio: 'ignore' }
    );

    ffmpeg.on('close', code => resolve(code === 0));
    ffmpeg.on('error', () => resolve(false));
  });
};

describe('Gemini video analysis E2E', () => {
  jest.setTimeout(420000);

  const harness = new TestHarness();
  let serverAvailable = false;
  let shouldSkip = false;
  let agentId: string | null = null;
  let sessionId: string | null = null;
  let videoPath: string | null = null;

  beforeAll(async () => {
    serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    if (!serverAvailable) {
      console.log('Skipping: dev server unavailable (run pnpm run dev)');
      shouldSkip = true;
      return;
    }

    try {
      const agent = await harness.createTestAgent({
        name: 'Gemini Video Analysis',
        provider: 'gemini',
        model: GEMINI_MODEL,
        toolIds: ['p1_chat'],
        systemPrompt: 'You analyze video files. Keep responses concise.',
        hidden: true,
      });
      agentId = agent.id;
    } catch (error) {
      console.log(`Skipping: unable to create test agent (${error})`);
      shouldSkip = true;
      return;
    }

    const bootstrap = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        agent_id: agentId,
        message: 'Reply with "ready".',
        await_response: true,
      },
      'root-agent',
      { sessionId: null, timeout: BOOTSTRAP_TIMEOUT_MS, reason: 'Gemini video analysis bootstrap' }
    );

    if (!bootstrap.success) {
      if (harness.looksLikeProviderMisconfiguration(bootstrap)) {
        console.log('Skipping: Gemini provider not configured');
        shouldSkip = true;
        return;
      }
      throw new Error(bootstrap.error || bootstrap.response || 'Bootstrap failed');
    }

    sessionId = bootstrap.sessionId ?? null;
    if (!sessionId) {
      throw new Error('Missing sessionId from bootstrap response');
    }

    const sessionPath = path.join(
      PathManager.getUserDataPath(),
      'agents',
      agentId,
      'sessions',
      sessionId
    );
    videoPath = path.join(sessionPath, TEST_VIDEO_NAME);

    const videoCreated = await createTestVideo(videoPath);
    if (!videoCreated) {
      console.log('Skipping: ffmpeg unavailable or failed to create video fixture');
      shouldSkip = true;
      return;
    }
  });

  afterAll(async () => {
    if (videoPath && fs.existsSync(videoPath)) {
      fs.unlinkSync(videoPath);
    }
    if (serverAvailable) {
      await harness.cleanup();
    }
  });

  it('analyzes a local MP4 via @filepath prompt', async () => {
    if (shouldSkip || !agentId || !sessionId || !videoPath) {
      return;
    }

    const result = await harness.executeTool(
      'p1_chat',
      {
        action: 'send_message',
        agent_id: agentId,
        session_id: sessionId,
        message: `Analyze the video at @./${TEST_VIDEO_NAME}. Describe the scene and dominant color in one sentence. Do not include base64 or raw file contents.`,
      },
      'root-agent',
      { sessionId: null, timeout: ANALYSIS_TIMEOUT_MS, reason: 'Gemini video analysis' }
    );

    const response = result.response?.trim() ?? '';
    const normalized = response.toLowerCase();

    if (!result.success) {
      if (harness.looksLikeProviderMisconfiguration(result)) {
        console.log('Skipping: Gemini provider unavailable');
        return;
      }
      throw new Error(result.error || response || 'Gemini video analysis failed');
    }

    expect(response.length).toBeGreaterThan(0);

    if (looksLikeBase64(response)) {
      throw new Error('Gemini returned base64-like output instead of analysis');
    }

    const unsupported =
      normalized.includes('video') &&
      (normalized.includes('not supported') ||
        normalized.includes('unsupported') ||
        normalized.includes('cannot') ||
        normalized.includes('unable'));
    expect(unsupported).toBe(false);

    const describesVideo =
      normalized.includes('red') ||
      normalized.includes('solid') ||
      normalized.includes('single color') ||
      normalized.includes('uniform') ||
      normalized.includes('color') ||
      normalized.includes('blank') ||
      normalized.includes('frame') ||
      normalized.includes('screen');
    expect(describesVideo).toBe(true);
  });
});
