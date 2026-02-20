/**
 * Focused E2E smoke for custom_web_suno audio-upload submit behavior.
 *
 * Goal: verify the generate_from_audio flow reaches upload + submit.
 * We intentionally keep maxWaitMs short and accept a "no new song yet" timeout,
 * as long as upload/submit did not fail.
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_suno/custom_suno_upload_submit.e2e.test.ts
 *
 * Optional:
 *   SUNO_WINDOW_ID=<existing logged-in Suno window id>
 */

import { TestHarness } from '@aglit-ai/testing';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 140_000;

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  const textToParse =
    rawContent?.type === 'text' && rawContent.text ? rawContent.text : result.response;
  const parsed = JSON.parse(stripExecutionIdSuffix(textToParse));
  if (typeof parsed === 'string') {
    const trimmed = stripExecutionIdSuffix(parsed);
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return parsed;
}

function createSineWaveWav(): string {
  const filePath = path.join(os.tmpdir(), `aglit-suno-upload-submit-${Date.now()}.wav`);
  const sampleRate = 16000;
  const seconds = 1;
  const totalSamples = sampleRate * seconds;
  const pcm = Buffer.alloc(totalSamples * 2);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const sample = Math.round(Math.sin(2 * Math.PI * 440 * t) * 12000);
    pcm.writeInt16LE(sample, i * 2);
  }

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);

  fs.writeFileSync(filePath, Buffer.concat([header, pcm]));
  return filePath;
}

async function invokeTool(agentId: string, payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_suno', payload },
    agentId,
    { timeout: TOOL_TIMEOUT_MS }
  );

  if (!result.success) {
    throw new Error(result.error || 'Invoke failed');
  }

  return parseToolResultJson(result);
}

async function main() {
  console.log('🧪 custom_web_suno upload-submit E2E');
  console.log('='.repeat(44));

  const available = await harness.ensureServerAvailable({ attempts: 10, delayMs: 1000 });
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  const agent = await harness.createTestAgent({
    name: 'custom_suno_upload_submit_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
    hidden: true,
  });

  const clipPath = createSineWaveWav();
  try {
    const payload: Record<string, unknown> = {
      action: 'generate_from_audio',
      audioPath: clipPath,
      prompt: `upload submit check ${Date.now()}`,
      waitMs: 700,
      maxWaitMs: 3000,
    };

    const windowId = process.env.SUNO_WINDOW_ID?.trim();
    if (windowId) payload.windowId = windowId;

    const parsed = await invokeTool(agent.id, payload);
    const success = parsed?.success === true;

    if (success) {
      console.log('✅ success=true; upload+submit path completed and song link surfaced quickly');
      await harness.cleanup();
      process.exit(0);
    }

    const errorText = typeof parsed?.error === 'string' ? parsed.error : '';

    if (
      errorText.includes('Suno did not surface a newly generated song link after upload') ||
      errorText.includes('The upload may still be processing or failed')
    ) {
      console.log(
        '✅ upload+submit reached; no fresh song link within short maxWaitMs (expected for this probe)'
      );
      await harness.cleanup();
      process.exit(0);
    }

    if (
      errorText.includes('not_logged_in_or_blocked') ||
      errorText.toLowerCase().includes('suno login required')
    ) {
      console.log('⚠️ skipped: Suno login is required in the current browser profile');
      await harness.cleanup();
      process.exit(0);
    }

    if (errorText.includes('submit button did not become clickable')) {
      throw new Error(`Submit regression detected: ${errorText}`);
    }

    if (errorText.includes('Failed to select audio input file')) {
      throw new Error(`Upload segment failed: ${errorText}`);
    }

    throw new Error(`Unexpected tool failure: ${errorText || JSON.stringify(parsed)}`);
  } catch (error) {
    console.error('❌ FAIL:', error instanceof Error ? error.message : String(error));
    await harness.cleanup();
    process.exit(1);
  } finally {
    try {
      fs.unlinkSync(clipPath);
    } catch {
      // ignore
    }
  }
}

main().catch(async error => {
  console.error('❌ Fatal:', error instanceof Error ? error.message : String(error));
  await harness.cleanup();
  process.exit(1);
});
