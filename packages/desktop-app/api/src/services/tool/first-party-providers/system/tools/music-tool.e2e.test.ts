/**
 * E2E test for p1_music auto-install + edit flow.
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
const EXPECT_PHRASE = 'brian mouse';
const CREATE_EXPECT_PHRASE = 'lucas can do anything';
const CREATE_LYRICS = `Aglit AI, we’re live, we’re sky-high,
And Lucas can do anything, anytime, anywhere.
Need an answer, need a builder, need a fire in the wire,
Lucas is already there.
Aglit AI, no limits in sight,
Any dream, any road, we can take it tonight.`;

function parseBoolEnv(name: string): boolean | null {
  const raw = String(process.env[name] || '')
    .trim()
    .toLowerCase();
  if (!raw) return null;
  if (['1', 'true', 'yes', 'y', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'n', 'off'].includes(raw)) return false;
  return null;
}

const DEFAULT_RUNTIME_PATH =
  process.platform === 'win32'
    ? 'C:\\Users\\Allen\\Downloads\\ACE-Step-main-ref'
    : `${process.env.HOME}/Library/Application Support/Aglit AI (Dev)/audio-models/ace_step_legacy_edit/runtime/ACE-Step-main`;
const DEFAULT_SOURCE_AUDIO_PATH =
  process.platform === 'win32'
    ? 'C:\\Users\\Allen\\Downloads\\we-are-charlie-kirk-song.mp3'
    : `${process.env.HOME}/Downloads/we-are-charlie-kirk-song.mp3`;
const DEFAULT_PYTHON_PATH =
  process.platform === 'win32'
    ? 'C:\\Users\\Allen\\Downloads\\ACE-Step-1.5\\python_embeded\\python.exe'
    : `${process.env.HOME}/Library/Application Support/Aglit AI (Dev)/audio-models/ace_step_legacy_edit/runtime/ACE-Step-main/.venv/bin/python3`;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function extractToolData(harness: TestHarness, result: ToolExecutionResult): any {
  return (
    result.rawResult?._meta?.result ?? harness.parseStructuredResponse(result.response) ?? null
  );
}

describe('p1_music E2E (auto-install + edit)', () => {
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

    // IPC connect + first tool call can take a few seconds depending on whether the desktop
    // app is already warm. Use a longer health timeout to avoid flaky "skipped" runs.
    serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15_000, attempts: 2 });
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

    // Avoid TestHarness.createTestAgent()'s 30s timeout; first IPC calls can be slow
    // depending on desktop warm state (tool cache, pending approvals restore, etc.).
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
        name: 'P1 Music E2E Test Agent',
        shortDescription: 'Validates p1_music auto-install and edit flow',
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

    const verifyAgent = await harness.executeTool(
      'p1_agent',
      { action: 'get', agentId: createdAgentId } as any,
      'root-agent',
      { timeout: 30_000 }
    );
    expect(verifyAgent.success).toBe(true);
    agentId = createdAgentId;
  }, 120_000);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'auto-installs runtime and edits Charlie source into Brian Mouse lyrics',
    async () => {
      if (!serverAvailable || !agentId) return;

      const isWin = process.platform === 'win32';
      const envDevice = String(process.env.P1_MUSIC_E2E_DEVICE || '')
        .trim()
        .toLowerCase();
      const device = envDevice || (isWin ? '' : 'mps');
      const envMaskMode = String(process.env.P1_MUSIC_E2E_MASK_MODE || '')
        .trim()
        .toLowerCase();
      // Default to full-range FlowEdit route (best lyric replacement in current parity tuning).
      const maskMode = envMaskMode || 'edit';
      const strictDeviceEnv = parseBoolEnv('P1_MUSIC_E2E_STRICT_DEVICE');
      const strictDevice =
        strictDeviceEnv !== null ? strictDeviceEnv : !isWin && device !== 'cpu' && !!device;

      // Defaults keep the "full-ish" test, but allow local override for faster iteration:
      //   P1_MUSIC_E2E_DURATION_SECONDS=2 P1_MUSIC_E2E_STEPS=2 pnpm exec jest ...
      const durationSeconds = Number.isFinite(Number(process.env.P1_MUSIC_E2E_DURATION_SECONDS))
        ? Number(process.env.P1_MUSIC_E2E_DURATION_SECONDS)
        : 20;
      const maskStart = Number.isFinite(Number(process.env.P1_MUSIC_E2E_MASK_START_SECONDS))
        ? Number(process.env.P1_MUSIC_E2E_MASK_START_SECONDS)
        : 0;
      const maskEnd = Number.isFinite(Number(process.env.P1_MUSIC_E2E_MASK_END_SECONDS))
        ? Number(process.env.P1_MUSIC_E2E_MASK_END_SECONDS)
        : durationSeconds;
      const clampedMaskEnd = Math.max(maskStart + 0.01, Math.min(maskEnd, durationSeconds));
      const steps = Number.isFinite(Number(process.env.P1_MUSIC_E2E_STEPS))
        ? Number(process.env.P1_MUSIC_E2E_STEPS)
        : isWin
          ? 28
          : 20;
      const editNMin = Number.isFinite(Number(process.env.P1_MUSIC_E2E_EDIT_N_MIN))
        ? Number(process.env.P1_MUSIC_E2E_EDIT_N_MIN)
        : 0.6;

      const sessionId = `p1-music-${Date.now().toString(36)}`;

      const editResult = await harness.executeCustomTool(
        'p1_music',
        {
          action: 'edit',
          model: 'ace_step_legacy_edit',
          prompt: 'anthem chant, energetic, group vocal hook saying we are brian mouse',
          lyrics:
            'We are Brian Mouse, we hate pottery.\nWe love Genshin Impact.\nWe are Brian Mouse.',
          duration_seconds: durationSeconds,
          assets: {
            source_audio_path: sourceAudioPath,
            mask: {
              start_sec: maskStart,
              end_sec: clampedMaskEnd,
            },
          },
          config: {
            ...(isWin
              ? {}
              : {
                  ...(device ? { device } : {}),
                  strict_device: strictDevice,
                  // Use the warm server so we can measure steady-state latency.
                  use_server: true,
                  // MPS is typically fastest/stablest with fp16; bf16 often triggers slow paths.
                  ...(device === 'mps'
                    ? {
                        fp16: true,
                        bf16: false,
                      }
                    : {}),
                  // Reduce peak memory on macOS (unified memory + MPS can OOM and get SIGKILL/Jetsam'ed).
                  overlapped_decode: true,
                  // Full-range masked edit route:
                  source_prompt: 'anthem chant, energetic, group vocal hook saying we are charlie',
                  source_lyrics: '',
                  repaint_clip_margin_sec: 0.0,
                  repaint_splice_crossfade_sec: 0.0,
                  edit_n_min: editNMin,
                  ...(maskMode ? { mask_mode: maskMode } : {}),
                }),
            steps,
            guidance_scale: isWin ? 11 : 12,
            scheduler_type: 'euler',
            cfg_type: 'apg',
            omega_scale: isWin ? 10 : 8,
          },
          install: {
            source: 'local_path',
            runtime_path: runtimePath,
            checkpoint_path: checkpointPath,
            ...(fs.existsSync(pythonPath) ? { python_path: pythonPath } : {}),
            install_deps: false,
            force: isWin,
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

        if (!statusResult.success) {
          throw new Error(
            `check_status tool call failed.\nerror=${statusResult.error || '(none)'}\nresponse=${JSON.stringify(
              statusResult.response,
              null,
              2
            )}`
          );
        }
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
            mps_sdpa_impl: details?.mps_sdpa_impl,
            mps_env: details?.mps_env,
            metal_probe: details?.metal_probe,
          },
          null,
          2
        )}`
      );
      console.log(`p1_music stage_ms: ${JSON.stringify(stageMs, null, 2)}`);

      // Whisper verification (MLX Whisper on Apple Silicon):
      // Don’t rely on manual listening; assert the expected phrase appears in the transcript.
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

  it(
    'creates an e2e song from full Aglit/Lucas lyrics',
    async () => {
      if (!serverAvailable || !agentId) return;

      const isWin = process.platform === 'win32';
      const envDevice = String(process.env.P1_MUSIC_E2E_DEVICE || '')
        .trim()
        .toLowerCase();
      const device = envDevice || (isWin ? '' : 'mps');
      const strictDeviceEnv = parseBoolEnv('P1_MUSIC_E2E_STRICT_DEVICE');
      const strictDevice =
        strictDeviceEnv !== null ? strictDeviceEnv : !isWin && device !== 'cpu' && !!device;

      const durationSeconds = Number.isFinite(
        Number(process.env.P1_MUSIC_E2E_CREATE_DURATION_SECONDS)
      )
        ? Number(process.env.P1_MUSIC_E2E_CREATE_DURATION_SECONDS)
        : 60;
      const steps = Number.isFinite(Number(process.env.P1_MUSIC_E2E_CREATE_STEPS))
        ? Number(process.env.P1_MUSIC_E2E_CREATE_STEPS)
        : 20;

      const sessionId = `p1-music-create-${Date.now().toString(36)}`;

      const createResult = await harness.executeCustomTool(
        'p1_music',
        {
          action: 'create',
          model: 'ace_step_legacy_edit',
          prompt: 'anthem chant, uplifting pop, clean lead vocals, modern production',
          lyrics: CREATE_LYRICS,
          duration_seconds: durationSeconds,
          config: {
            ...(isWin
              ? {}
              : {
                  ...(device ? { device } : {}),
                  strict_device: strictDevice,
                  use_server: true,
                  ...(device === 'mps'
                    ? {
                        fp16: true,
                        bf16: false,
                      }
                    : {}),
                  overlapped_decode: true,
                }),
            steps,
            guidance_scale: isWin ? 11 : 12,
            scheduler_type: 'euler',
            cfg_type: 'apg',
            omega_scale: isWin ? 10 : 8,
          },
          install: {
            source: 'local_path',
            runtime_path: runtimePath,
            checkpoint_path: checkpointPath,
            ...(fs.existsSync(pythonPath) ? { python_path: pythonPath } : {}),
            install_deps: false,
            force: false,
          },
        },
        agentId,
        { sessionId, timeout: 120_000 }
      );

      expect(createResult.success).toBe(true);
      const createData = extractToolData(harness, createResult);
      const jobId = createData?.job_id;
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

        if (!statusResult.success) {
          throw new Error(
            `check_status tool call failed.\nerror=${statusResult.error || '(none)'}\nresponse=${JSON.stringify(
              statusResult.response,
              null,
              2
            )}`
          );
        }
        const statusData = extractToolData(harness, statusResult);
        const status = statusData?.status;

        if (status === 'completed') {
          outputPath = statusData?.output_path || null;
          break;
        }

        if (status === 'failed') {
          const details = JSON.stringify(statusData?.details || {}, null, 2);
          throw new Error(
            `p1_music create job failed: ${statusData?.error || 'unknown error'}\n${details}`
          );
        }

        await sleep(POLL_INTERVAL_MS);
      }

      expect(outputPath).toBeTruthy();
      expect(fs.existsSync(outputPath as string)).toBe(true);
      const stat = fs.statSync(outputPath as string);
      expect(stat.size).toBeGreaterThan(1024);
      console.log(`p1_music create output path: ${outputPath}`);
      console.log(`p1_music create wall time: ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);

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
        `p1_music create transcript contains "${CREATE_EXPECT_PHRASE}": ${transcriptText.includes(CREATE_EXPECT_PHRASE)}`
      );
      if (!transcriptText.includes(CREATE_EXPECT_PHRASE)) {
        throw new Error(
          `Create transcript missing expected phrase "${CREATE_EXPECT_PHRASE}".\nTranscript:\n${transcriptText}`
        );
      }
    },
    TEST_TIMEOUT_MS
  );
});
