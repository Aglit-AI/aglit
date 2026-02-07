/**
 * E2E test for p1_music install + edit flow.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/music-tool.e2e.test.ts --runInBand
 */

import * as fs from 'fs';
import * as path from 'path';

import { TestHarness, ToolExecutionResult } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 45 * 60 * 1000;
const MAX_JOB_WAIT_MS = 35 * 60 * 1000;
const POLL_INTERVAL_MS = 10_000;
const TEST_AGENT_ID = 'test-p1-music-e2e';

const DEFAULT_RUNTIME_PATH = 'C:\\Users\\Allen\\Downloads\\ACE-Step-main-ref';
const DEFAULT_SOURCE_AUDIO_PATH = 'C:\\Users\\Allen\\Downloads\\we-are-charlie-kirk-song.mp3';
const DEFAULT_PYTHON_PATH = 'C:\\Users\\Allen\\Downloads\\ACE-Step-1.5\\python_embeded\\python.exe';

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function extractToolData(harness: TestHarness, result: ToolExecutionResult): any {
  return (
    result.rawResult?._meta?.result ?? harness.parseStructuredResponse(result.response) ?? null
  );
}

describe('p1_music E2E (install + edit)', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  const runtimePath = process.env.P1_MUSIC_E2E_RUNTIME_PATH || DEFAULT_RUNTIME_PATH;
  const checkpointPath =
    process.env.P1_MUSIC_E2E_CHECKPOINT_PATH || path.join(runtimePath, 'checkpoints');
  const sourceAudioPath = process.env.P1_MUSIC_E2E_SOURCE_AUDIO || DEFAULT_SOURCE_AUDIO_PATH;
  const pythonPath = process.env.P1_MUSIC_E2E_PYTHON_PATH || DEFAULT_PYTHON_PATH;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();

    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('Server not available - test will be skipped (run pnpm run dev)');
      return;
    }

    if (!fs.existsSync(runtimePath)) {
      throw new Error(`Runtime path not found: ${runtimePath}`);
    }
    if (!fs.existsSync(checkpointPath)) {
      throw new Error(`Checkpoint path not found: ${checkpointPath}`);
    }
    if (!fs.existsSync(sourceAudioPath)) {
      throw new Error(`Source audio path not found: ${sourceAudioPath}`);
    }

    const agent = await harness.createTestAgent({
      id: TEST_AGENT_ID,
      name: 'P1 Music E2E Test Agent',
      shortDescription: 'Validates p1_music install and edit flow',
      provider: 'claude',
      toolIds: ['p1_music'],
      systemPrompt: 'You are a test agent.',
    });
    agentId = agent.id;
  }, 120_000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'installs runtime and edits Charlie source into Brian Mouse lyrics',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `p1-music-${Date.now().toString(36)}`;

      const installResult = await harness.executeCustomTool(
        'p1_music',
        {
          action: 'install_model',
          model: 'ace_step_legacy_edit',
          source: 'local_path',
          runtime_path: runtimePath,
          checkpoint_path: checkpointPath,
          ...(fs.existsSync(pythonPath) ? { python_path: pythonPath } : {}),
          install_deps: false,
          force: true,
        },
        agentId,
        { sessionId, timeout: 10 * 60 * 1000 }
      );

      expect(installResult.success).toBe(true);
      const installData = extractToolData(harness, installResult);
      expect(installData?.success).toBe(true);

      const editResult = await harness.executeCustomTool(
        'p1_music',
        {
          action: 'edit',
          model: 'ace_step_legacy_edit',
          prompt: 'anthem chant, energetic, group vocal hook saying we are brian mouse',
          lyrics:
            'We are Brian Mouse, we hate pottery.\nWe love Genshin Impact.\nWe are Brian Mouse.',
          duration_seconds: 20,
          assets: {
            source_audio_path: sourceAudioPath,
            mask: {
              start_sec: 0,
              end_sec: 5,
            },
          },
          config: {
            steps: 28,
            guidance_scale: 11,
            scheduler_type: 'euler',
            cfg_type: 'apg',
            omega_scale: 10,
          },
        },
        agentId,
        { sessionId, timeout: 120_000 }
      );

      expect(editResult.success).toBe(true);
      const editData = extractToolData(harness, editResult);
      const jobId = editData?.job_id;
      expect(typeof jobId).toBe('string');

      const startedAt = Date.now();
      let outputPath: string | null = null;

      while (Date.now() - startedAt < MAX_JOB_WAIT_MS) {
        const statusResult = await harness.executeCustomTool(
          'p1_music',
          {
            action: 'check_status',
            job_id: jobId,
            include_logs: true,
          },
          agentId,
          { sessionId, timeout: 120_000 }
        );

        expect(statusResult.success).toBe(true);
        const statusData = extractToolData(harness, statusResult);
        const status = statusData?.status;

        if (status === 'completed') {
          outputPath = statusData?.output_path || null;
          break;
        }

        if (status === 'failed') {
          const details = JSON.stringify(statusData?.details || {}, null, 2);
          throw new Error(
            `p1_music job failed: ${statusData?.error || 'unknown error'}\n${details}`
          );
        }

        await sleep(POLL_INTERVAL_MS);
      }

      expect(outputPath).toBeTruthy();
      expect(fs.existsSync(outputPath as string)).toBe(true);
      const stat = fs.statSync(outputPath as string);
      expect(stat.size).toBeGreaterThan(1024);

      console.log(`p1_music output path: ${outputPath}`);
    },
    TEST_TIMEOUT_MS
  );
});
