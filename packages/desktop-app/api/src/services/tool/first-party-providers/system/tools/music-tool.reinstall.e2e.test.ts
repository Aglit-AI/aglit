/**
 * Reinstall + run E2E for p1_music.
 *
 * Purpose:
 * - Force a clean reinstall of the ACE-Step runtime under userData/audio-models
 * - Run a short generation job end-to-end
 * - Verify the expected phrase via Whisper transcription (p1_office)
 *
 * Prerequisites:
 * - Dev server running locally (pnpm run dev)
 *
 * Run with:
 *   P1_MUSIC_E2E_BASE_PYTHON=/opt/homebrew/bin/python3.11 \
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js \
 *   packages/desktop-app/api/src/services/tool/first-party-providers/system/tools/music-tool.reinstall.e2e.test.ts \
 *   --runInBand
 */

import * as fs from 'fs';
import * as path from 'path';

import { TestHarness, ToolExecutionResult } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 90 * 60 * 1000;
const MAX_JOB_WAIT_MS = 60 * 60 * 1000;
const POLL_INTERVAL_MS = 10_000;
const TEST_AGENT_ID = 'test-p1-music-reinstall-e2e';
const EXPECT_PHRASE = 'brian mouse';

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function parseBoolEnv(name: string): boolean | null {
  const raw = String(process.env[name] || '')
    .trim()
    .toLowerCase();
  if (!raw) return null;
  if (['1', 'true', 'yes', 'y', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'n', 'off'].includes(raw)) return false;
  return null;
}

function extractToolData(harness: TestHarness, result: ToolExecutionResult): any {
  return (
    result.rawResult?._meta?.result ?? harness.parseStructuredResponse(result.response) ?? null
  );
}

describe('p1_music E2E (reinstall + run)', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();

    serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15_000, attempts: 2 });
    if (!serverAvailable) {
      console.log('Server not available - test will be skipped (run pnpm run dev)');
      return;
    }

    const toolIds = ['p1_music', 'p1_office'] as const;
    const toolIdToAgentSpecificToolContext: Record<string, { requires_approval: boolean }> = {};
    for (const toolId of toolIds) {
      toolIdToAgentSpecificToolContext[toolId] = { requires_approval: false };
    }

    const createAgent = await harness.executeTool(
      'p1_agent',
      {
        action: 'create',
        id: TEST_AGENT_ID,
        name: 'P1 Music Reinstall E2E Test Agent',
        shortDescription: 'Reinstall p1_music runtime and run one short generation',
        providerSettings: { chatProvider: 'claude' },
        toolIds: [...toolIds],
        toolIdToAgentSpecificToolContext,
        systemPrompt: 'You are a test agent.',
        hidden: true,
      } as any,
      'root-agent',
      { timeout: 120_000 }
    );
    expect(createAgent.success).toBe(true);

    const createdAgentId =
      createAgent.rawResult?._meta?.agentId ??
      createAgent.rawResult?.agentId ??
      (createAgent.rawResult as any)?._meta?.result?.agentId ??
      TEST_AGENT_ID;

    agentId = createdAgentId;
  }, 120_000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'uninstalls model, reinstalls, generates a clip, and validates transcript',
    async () => {
      if (!serverAvailable || !agentId) return;

      const sessionId = `p1-music-reinstall-${Date.now().toString(36)}`;

      const basePython =
        String(process.env.P1_MUSIC_E2E_BASE_PYTHON || '').trim() || '/opt/homebrew/bin/python3.11';
      if (!fs.existsSync(basePython)) {
        throw new Error(
          `Base python not found: ${basePython}. Set P1_MUSIC_E2E_BASE_PYTHON to a Python 3.10/3.11 interpreter.`
        );
      }

      const envDevice = String(process.env.P1_MUSIC_E2E_DEVICE || '')
        .trim()
        .toLowerCase();
      const device = envDevice || (process.platform === 'darwin' ? 'mps' : '');
      const strictDeviceEnv = parseBoolEnv('P1_MUSIC_E2E_STRICT_DEVICE');
      const strictDevice =
        strictDeviceEnv !== null ? strictDeviceEnv : process.platform === 'darwin' && !!device;

      const durationSeconds = Number.isFinite(Number(process.env.P1_MUSIC_E2E_DURATION_SECONDS))
        ? Number(process.env.P1_MUSIC_E2E_DURATION_SECONDS)
        : 8;
      const steps = Number.isFinite(Number(process.env.P1_MUSIC_E2E_STEPS))
        ? Number(process.env.P1_MUSIC_E2E_STEPS)
        : 4;

      // 1) Uninstall (cleanup)
      const uninstall = await harness.executeCustomTool(
        'p1_music',
        {
          action: 'uninstall_model',
          model: 'ace_step_legacy_edit',
          remove_outputs: true,
        },
        agentId,
        { sessionId, timeout: 120_000 }
      );
      expect(uninstall.success).toBe(true);

      // 2) Run a short create job with force install
      const createResult = await harness.executeCustomTool(
        'p1_music',
        {
          action: 'create',
          model: 'ace_step_legacy_edit',
          prompt: 'anthem chant, energetic, group vocal hook saying we are brian mouse',
          lyrics:
            'We are Brian Mouse, we hate pottery.\nWe love Genshin Impact.\nWe are Brian Mouse.',
          duration_seconds: durationSeconds,
          config: {
            ...(device ? { device } : {}),
            strict_device: strictDevice,
            use_server: true,
            steps,
            guidance_scale: process.platform === 'win32' ? 11 : 7,
            scheduler_type: 'euler',
            cfg_type: 'apg',
            omega_scale: process.platform === 'win32' ? 10 : 8,
            // Reduce peak memory on macOS (unified memory + MPS can OOM).
            overlapped_decode: true,
            ...(device === 'mps'
              ? {
                  fp16: true,
                  bf16: false,
                }
              : {}),
          },
          install: {
            // Let the tool choose the best available runtime source (github/hardcoded/bundled/local).
            force: true,
            python_path: basePython,
            install_deps: true,
          },
        },
        agentId,
        { sessionId, timeout: 5 * 60_000 }
      );

      expect(createResult.success).toBe(true);
      const createData = extractToolData(harness, createResult);
      const jobId = createData?.job_id;
      expect(typeof jobId).toBe('string');

      const startedAt = Date.now();
      let outputPath: string | null = null;
      let completionDetails: any | null = null;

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
          completionDetails = statusData?.details || null;
          break;
        }

        if (status === 'failed') {
          const details = JSON.stringify(statusData?.details || {}, null, 2);
          throw new Error(
            `p1_music job failed: ${statusData?.error || 'unknown error'}\n${details}`
          );
        }

        if (status === 'not_found') {
          const details = JSON.stringify(statusData?.details || {}, null, 2);
          throw new Error(`p1_music job not found (likely server restart/HMR):\n${details}`);
        }

        await sleep(POLL_INTERVAL_MS);
      }

      expect(outputPath).toBeTruthy();
      expect(fs.existsSync(outputPath as string)).toBe(true);
      const stat = fs.statSync(outputPath as string);
      expect(stat.size).toBeGreaterThan(1024);

      const elapsedMs = Date.now() - startedAt;
      const details = completionDetails || {};
      const stageMs = details?.stage_ms || null;

      console.log(`p1_music output path: ${outputPath}`);
      console.log(`p1_music job wall time: ${(elapsedMs / 1000).toFixed(1)}s`);
      console.log(
        `p1_music device summary: ${JSON.stringify(
          {
            requested_device: details?.requested_device,
            strict_device: details?.strict_device,
            device: details?.device,
            dtype: details?.dtype,
            pipeline_device: details?.pipeline_device,
            pipeline_dtype: details?.pipeline_dtype,
            module_devices: details?.module_devices,
            mps_is_built: details?.mps_is_built,
            mps_available: details?.mps_available,
            torch_version: details?.torch_version,
            platform: details?.platform,
            maxrss_mb: details?.maxrss_mb,
            metal_probe: details?.metal_probe,
          },
          null,
          2
        )}`
      );
      console.log(`p1_music stage_ms: ${JSON.stringify(stageMs, null, 2)}`);

      // 3) Whisper verification (do not rely on manual listening)
      const transcriptResult = await harness.executeCustomTool(
        'p1_office',
        {
          tool: 'transcribe',
          action: 'file',
          audio_path: outputPath,
          model: 'turbo',
          diarize: false,
          live_stream: false,
          write_to_file: false,
          open_file: false,
        },
        agentId,
        { sessionId, timeout: 10 * 60_000 }
      );
      expect(transcriptResult.success).toBe(true);
      const transcriptData = extractToolData(harness, transcriptResult);
      const transcriptText = String(transcriptData?.text || '').toLowerCase();
      console.log(
        `p1_music transcript contains "${EXPECT_PHRASE}": ${transcriptText.includes(EXPECT_PHRASE)}`
      );
      if (!transcriptText.includes(EXPECT_PHRASE)) {
        throw new Error(
          `Transcript missing expected phrase "${EXPECT_PHRASE}".\nTranscript:\n${transcriptText}`
        );
      }
    },
    TEST_TIMEOUT_MS
  );
});
