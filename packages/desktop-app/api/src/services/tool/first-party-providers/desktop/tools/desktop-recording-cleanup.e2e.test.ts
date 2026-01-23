/**
 * E2E tests for screen recording cleanup on session end and tool pause.
 *
 * Prerequisites:
 *   - Dev server running locally (pnpm run dev)
 *   - macOS environment (screencapture required)
 *
 * Run with:
 *   pnpm exec jest --config packages/desktop-app/api/jest.integration.config.js packages/desktop-app/api/src/services/tool/first-party-providers/desktop/tools/desktop-recording-cleanup.e2e.test.ts --runInBand
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import { TestHarness } from '@aglit-ai/testing';

const TEST_TIMEOUT_MS = 120000;
const ROOT_AGENT_ID = 'root-agent';
const SESSION_CONFIG_FILENAME = 'session-config.json';

jest.setTimeout(TEST_TIMEOUT_MS);

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const resolvePendingApprovals = (result: any): Array<{ id: string }> => {
  const meta = result?.rawResult?._meta?.result ?? result?.rawResult?.result ?? result?.rawResult;
  const pendingApprovals = meta?.pendingApprovals ?? meta?.pending ?? [];
  return Array.isArray(pendingApprovals) ? pendingApprovals : [];
};

const resolveUserDataPath = () =>
  process.env.AGLIT_USER_DATA_PATH ??
  path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');

const ensureAutoApproveSession = async (sessionId: string) => {
  const userDataPath = resolveUserDataPath();
  const sessionPath = path.join(userDataPath, 'agents', ROOT_AGENT_ID, 'sessions', sessionId);
  const configPath = path.join(sessionPath, SESSION_CONFIG_FILENAME);

  await fs.promises.mkdir(sessionPath, { recursive: true });

  let config: Record<string, any> = {};
  try {
    const raw = await fs.promises.readFile(configPath, 'utf-8');
    config = JSON.parse(raw) as Record<string, any>;
  } catch {
    config = {};
  }

  config.autoApproveTools = true;
  const timestamp = new Date().toISOString();
  config.updatedAt = timestamp;
  config.createdAt = config.createdAt ?? timestamp;

  await fs.promises.writeFile(configPath, JSON.stringify(config, null, 2), 'utf-8');
};

describe('Desktop recording cleanup E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;

  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
    if (!serverAvailable) {
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      return;
    }

    agentId = ROOT_AGENT_ID;
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    if (harness) {
      await harness.cleanup();
    }
  });

  it(
    'stops recording when the session ends',
    async () => {
      if (!serverAvailable || !agentId) return;
      if (process.platform !== 'darwin') return;

      const sessionId = `recording-stop-${Date.now().toString(36)}`;
      await ensureAutoApproveSession(sessionId);

      const startResult = await harness.executeTool(
        'p1_desktop',
        { action: 'start_recording', display: 1 },
        agentId,
        { sessionId, timeout: 15000 }
      );
      if (!startResult.success) {
        console.log(`start_recording failed: ${startResult.error || startResult.response}`);
        return;
      }

      await sleep(1000);

      const stopSessionResult = await harness.executeTool(
        'p1_system',
        { action: 'stop_session', sessionId },
        agentId,
        { sessionId, timeout: 10000 }
      );
      if (!stopSessionResult.success) {
        console.log(
          `stop_session failed: ${stopSessionResult.error || stopSessionResult.response}`
        );
        return;
      }

      await sleep(1500);

      const stopRecordingResult = await harness.executeTool(
        'p1_desktop',
        { action: 'stop_recording' },
        agentId,
        { sessionId, timeout: 15000 }
      );
      const stopRecordingMeta = stopRecordingResult.rawResult?._meta ?? {};
      const stopRecordingErrored =
        stopRecordingResult.success === false ||
        stopRecordingMeta.agentToolError === true ||
        Boolean(stopRecordingMeta.error);
      expect(stopRecordingErrored).toBe(true);
    },
    TEST_TIMEOUT_MS
  );

  it(
    'stops recording when tool approval pauses the session',
    async () => {
      if (!serverAvailable || !agentId) return;
      if (process.platform !== 'darwin') return;

      const sessionId = `recording-pause-${Date.now().toString(36)}`;
      await ensureAutoApproveSession(sessionId);

      const startResult = await harness.executeTool(
        'p1_desktop',
        { action: 'start_recording', display: 1 },
        agentId,
        { sessionId, timeout: 15000 }
      );
      if (!startResult.success) {
        console.log(`start_recording failed: ${startResult.error || startResult.response}`);
        return;
      }

      const pendingPromise = harness.executeTool(
        'p1_system',
        {
          action: 'request_user_input',
          summary: 'Confirm pause cleanup',
          details: 'Test tool pause recording cleanup.',
          actions: [{ id: 'ok', label: 'Ok' }],
        },
        agentId,
        { sessionId, timeout: 30000 }
      );

      await sleep(1000);

      const listResult = await harness.executeTool(
        'p1_approvals',
        { action: 'list', sessionId },
        agentId,
        { sessionId, timeout: 10000 }
      );
      if (!listResult.success) {
        console.log(`list approvals failed: ${listResult.error || listResult.response}`);
        return;
      }
      const pendingApprovals = resolvePendingApprovals(listResult);
      if (pendingApprovals.length === 0) {
        console.log('⚠️ No pending approvals found, skipping');
        return;
      }

      const stopRecordingResult = await harness.executeTool(
        'p1_desktop',
        { action: 'stop_recording' },
        agentId,
        { sessionId, timeout: 15000 }
      );
      const stopRecordingMeta = stopRecordingResult.rawResult?._meta ?? {};
      const stopRecordingErrored =
        stopRecordingResult.success === false ||
        stopRecordingMeta.agentToolError === true ||
        Boolean(stopRecordingMeta.error);
      expect(stopRecordingErrored).toBe(true);

      const toolExecutionId = pendingApprovals[0]?.id;
      if (typeof toolExecutionId !== 'string') {
        console.log('⚠️ Missing tool execution id, skipping');
        return;
      }

      await harness.approvePendingTool({
        agentId,
        toolExecutionId,
        toolName: 'p1_system_request_user_input',
        sessionId,
        manualActionId: 'ok',
      });

      const pendingResolved = await pendingPromise;
      expect(pendingResolved.success).toBe(true);
    },
    TEST_TIMEOUT_MS
  );
});
