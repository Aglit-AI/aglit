import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { TestHarness } from '@aglit-ai/testing';

import {
  cleanupHarnessWithTimeout,
  closeTrackedTabs,
  invokeCustomTool,
  trackTabId,
} from './genai-e2e-helpers.js';

type Provider = 'suno' | 'gemini' | 'grok';

type ProviderRun = {
  provider: Provider;
  prompt: string;
  response: string;
  error?: string;
  attachments: string[];
  description: string;
};

const harness = new TestHarness();
const SESSION_ID = `audio-matrix-${Date.now().toString(36)}`;

const toCleanText = (value: unknown): string =>
  String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();

const toStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];

const describeAsset = (filePath: string): string => {
  const base = path.basename(filePath);
  if (!fs.existsSync(filePath)) {
    return `${base} (missing on disk)`;
  }
  const size = fs.statSync(filePath).size;
  let durationInfo = '';
  if (process.platform === 'darwin') {
    try {
      const info = execFileSync('afinfo', [filePath], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const durationMatch = info.match(/estimated duration:\s+([0-9.]+)\s+sec/i);
      if (durationMatch?.[1]) {
        durationInfo = `, duration ${Number(durationMatch[1]).toFixed(1)}s`;
      }
    } catch {
      // best effort
    }
  }
  return `${base} (${size} bytes${durationInfo})`;
};

const toRunResult = (provider: Provider, prompt: string, raw: any): ProviderRun => {
  const attachments = toStringArray(raw?.attachments);
  const error = toCleanText(raw?.error) || undefined;
  const response = toCleanText(raw?.response);
  const description =
    attachments.length > 0
      ? attachments.map(describeAsset).join('; ')
      : error || 'no downloadable asset';
  return {
    provider,
    prompt,
    response,
    error,
    attachments,
    description,
  };
};

async function main(): Promise<void> {
  const available = await harness.ensureServerAvailable({
    attempts: 10,
    delayMs: 1_000,
    timeoutMs: 4_000,
  });
  if (!available) {
    throw new Error('Server not available. Start with `pnpm run dev`.');
  }

  const agent = await harness.createTestAgent({
    name: 'Audio Matrix E2E',
    toolIds: [
      'p1_custom',
      'p1_browser',
      'p1_system',
      'custom_web_suno',
      'custom_web_gemini',
      'custom_web_grok',
    ],
  });

  const tabIds = new Set<string>();
  const runs: ProviderRun[] = [];

  try {
    const recordProviderError = (provider: Provider, prompt: string, error: unknown): void => {
      const message =
        error instanceof Error ? toCleanText(error.message) : toCleanText(String(error));
      runs.push({
        provider,
        prompt,
        response: '',
        error: message || 'unknown error',
        attachments: [],
        description: message || 'unknown error',
      });
    };

    const sunoPrompt =
      'Use the uploaded melody as motif and generate one short song with clear vocals using the exact provided lyrics.';
    console.log('➡️ running suno open/generate_song');
    try {
      const sunoOpen = await invokeCustomTool({
        harness,
        agentId: agent.id,
        sessionId: SESSION_ID,
        toolId: 'custom_web_suno',
        payload: { action: 'open' },
      });
      trackTabId(tabIds, sunoOpen);
      const suno = await invokeCustomTool({
        harness,
        agentId: agent.id,
        sessionId: SESSION_ID,
        toolId: 'custom_web_suno',
        payload: {
          action: 'generate_song',
          prompt: sunoPrompt,
          lyrics: [
            'Neon clocks tick in perfect time,',
            'Pixel rain and silver chime,',
            'Step by step the skyline glows,',
            'From dusk to dawn the rhythm flows.',
          ].join('\n'),
          style: 'chiptune-pop, clear female lead vocal, 118 bpm, bright mix',
          title: `Aglit Matrix ${Date.now().toString(36)}`,
          instrumental: false,
          maxWaitMs: 300_000,
          ...(sunoOpen?.windowId ? { windowId: sunoOpen.windowId } : {}),
        },
        timeoutMs: null,
      });
      trackTabId(tabIds, suno);
      runs.push(toRunResult('suno', sunoPrompt, suno));
    } catch (error) {
      recordProviderError('suno', sunoPrompt, error);
    }

    const geminiPrompt =
      'Generate a short electronic music loop and provide downloadable audio output.';
    console.log('➡️ running gemini open/send_chat');
    try {
      const geminiOpen = await invokeCustomTool({
        harness,
        agentId: agent.id,
        sessionId: SESSION_ID,
        toolId: 'custom_web_gemini',
        payload: { action: 'open' },
      });
      trackTabId(tabIds, geminiOpen);
      const gemini = await invokeCustomTool({
        harness,
        agentId: agent.id,
        sessionId: SESSION_ID,
        toolId: 'custom_web_gemini',
        payload: {
          action: 'send_chat',
          prompt: geminiPrompt,
          waitForResponse: true,
          responseTimeoutMs: 180_000,
          ...(geminiOpen?.windowId ? { windowId: geminiOpen.windowId } : {}),
        },
        timeoutMs: null,
      });
      trackTabId(tabIds, gemini);
      runs.push(toRunResult('gemini', geminiPrompt, gemini));
    } catch (error) {
      recordProviderError('gemini', geminiPrompt, error);
    }

    const grokPrompt =
      'Generate a short audio loop with a mellow synth vibe and provide a downloadable result.';
    console.log('➡️ running grok open/ask');
    try {
      const grokOpen = await invokeCustomTool({
        harness,
        agentId: agent.id,
        sessionId: SESSION_ID,
        toolId: 'custom_web_grok',
        payload: { action: 'open' },
      });
      trackTabId(tabIds, grokOpen);
      const grok = await invokeCustomTool({
        harness,
        agentId: agent.id,
        sessionId: SESSION_ID,
        toolId: 'custom_web_grok',
        payload: {
          action: 'ask',
          prompt: grokPrompt,
          generationTimeoutMs: 180_000,
          ...(grokOpen?.windowId ? { windowId: grokOpen.windowId } : {}),
        },
        timeoutMs: null,
      });
      trackTabId(tabIds, grok);
      runs.push(toRunResult('grok', grokPrompt, grok));
    } catch (error) {
      recordProviderError('grok', grokPrompt, error);
    }

    console.log(
      JSON.stringify(
        {
          sessionId: SESSION_ID,
          agentId: agent.id,
          runs,
        },
        null,
        2
      )
    );
  } finally {
    await closeTrackedTabs({
      harness,
      agentId: agent.id,
      sessionId: SESSION_ID,
      tabIds,
    });
    await cleanupHarnessWithTimeout({ harness, timeoutMs: 45_000 });
  }
}

main().catch(async error => {
  console.error(error);
  await cleanupHarnessWithTimeout({ harness, timeoutMs: 45_000 });
  process.exit(1);
});
