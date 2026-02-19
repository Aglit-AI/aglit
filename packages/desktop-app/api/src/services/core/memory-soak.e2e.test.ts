/// <reference types="jest" />
/**
 * Memory soak E2E test.
 *
 * This test drives repeated large terminal query responses and checks server
 * heap growth via /performance/memory snapshots. It is opt-in because it is
 * intentionally long-running.
 *
 * Prerequisites:
 * - API server running with AGLIT_PERF_LOGGING=1
 * - RUN_MEMORY_STRESS_E2E=true
 */

import { TestHarness, ToolExecutionResult } from '@aglit-ai/testing';

const SHOULD_RUN = process.env.RUN_MEMORY_STRESS_E2E === 'true';
const describeMemorySoak = SHOULD_RUN ? describe : describe.skip;

const TEST_TIMEOUT_MS = Number(process.env.AGLIT_MEMORY_SOAK_TIMEOUT_MS ?? 20 * 60 * 1000);
const ITERATIONS = Number(process.env.AGLIT_MEMORY_SOAK_ITERATIONS ?? 120);
const SOAK_COMMAND = process.env.AGLIT_MEMORY_SOAK_COMMAND ?? 'git ls-files';
const ALLOWED_HEAP_GROWTH_MB = Number(process.env.AGLIT_MEMORY_SOAK_ALLOWED_GROWTH_MB ?? 160);
const SNAPSHOT_WAIT_TIMEOUT_MS = Number(process.env.AGLIT_MEMORY_SOAK_SNAPSHOT_WAIT_MS ?? 90000);
const MEMORY_POLL_INTERVAL_MS = 2000;

type MemorySnapshot = {
  heapUsed: number;
  timestamp: number;
};

type MemoryStatsResponse = {
  current?: {
    heapUsedMB?: number;
    heapTotalMB?: number;
    heapUtilization?: number;
    rssMB?: number;
  };
  snapshots?: MemorySnapshot[];
};

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const isToolError = (result: ToolExecutionResult): boolean => {
  const meta = result.rawResult?._meta as
    | {
        exitCode?: number;
        agentToolError?: boolean;
      }
    | undefined;
  if (meta?.agentToolError === true) {
    return true;
  }
  if (typeof meta?.exitCode === 'number') {
    return meta.exitCode !== 0;
  }
  return result.success === false;
};

async function clearPerformanceMetrics(harness: TestHarness): Promise<void> {
  const response = await fetch(`${harness.baseUrl}/performance/clear`, { method: 'POST' });
  if (!response.ok) {
    throw new Error(`Failed to clear performance metrics: HTTP ${response.status}`);
  }
}

async function setPerformanceMetricsEnabled(harness: TestHarness, enabled: boolean): Promise<void> {
  const response = await fetch(`${harness.baseUrl}/performance/enabled`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ enabled }),
  });
  if (!response.ok) {
    throw new Error(
      `Failed to set performance metrics enabled=${enabled}: HTTP ${response.status}`
    );
  }
}

async function fetchMemoryStats(harness: TestHarness): Promise<MemoryStatsResponse> {
  const response = await fetch(`${harness.baseUrl}/performance/memory`);
  if (!response.ok) {
    throw new Error(`Failed to fetch memory stats: HTTP ${response.status}`);
  }
  const payload = (await response.json()) as MemoryStatsResponse;
  return payload || {};
}

function getSnapshotCount(stats: MemoryStatsResponse): number {
  return Array.isArray(stats.snapshots) ? stats.snapshots.length : 0;
}

function getHeapUsedMb(stats: MemoryStatsResponse): number | null {
  if (typeof stats.current?.heapUsedMB === 'number' && Number.isFinite(stats.current.heapUsedMB)) {
    return stats.current.heapUsedMB;
  }
  if (Array.isArray(stats.snapshots) && stats.snapshots.length > 0) {
    const latest = stats.snapshots[stats.snapshots.length - 1];
    return latest.heapUsed / (1024 * 1024);
  }
  return null;
}

async function waitForSnapshots(
  harness: TestHarness,
  minSnapshots: number,
  timeoutMs: number
): Promise<MemoryStatsResponse> {
  const start = Date.now();
  let lastStats: MemoryStatsResponse = {};
  while (Date.now() - start < timeoutMs) {
    lastStats = await fetchMemoryStats(harness);
    const count = getSnapshotCount(lastStats);
    if (count >= minSnapshots) {
      return lastStats;
    }
    await sleep(MEMORY_POLL_INTERVAL_MS);
  }

  throw new Error(
    `Timed out waiting for ${minSnapshots} memory snapshots (have ${getSnapshotCount(lastStats)}). ` +
      `Ensure the server started with AGLIT_PERF_LOGGING=1.`
  );
}

describeMemorySoak('Memory soak E2E', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let testAgentId = '';

  beforeAll(async () => {
    jest.setTimeout(TEST_TIMEOUT_MS);
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - memory soak test will be skipped.');
      console.log(`   ${error?.message || error}`);
      return;
    }

    if (!serverAvailable) {
      return;
    }

    const agent = await harness.createTestAgent({
      id: `memory-soak-agent-${Date.now().toString(36)}`,
      name: 'Memory Soak Test Agent',
      shortDescription: 'Runs high-volume terminal traffic for leak detection',
      provider: 'claude',
      toolIds: ['p1_terminal'],
      systemPrompt: 'You are a test agent for memory soak verification.',
      hidden: true,
    });
    testAgentId = agent.id;
  }, TEST_TIMEOUT_MS);

  afterAll(async () => {
    if (!harness || !serverAvailable) return;
    await harness.cleanup();
  });

  it(
    'keeps heap growth bounded during repeated large tool responses',
    async () => {
      if (!serverAvailable || !testAgentId) {
        return;
      }

      await clearPerformanceMetrics(harness);
      await setPerformanceMetricsEnabled(harness, true);

      const baselineStats = await waitForSnapshots(harness, 1, SNAPSHOT_WAIT_TIMEOUT_MS);
      const baselineHeapMb = getHeapUsedMb(baselineStats);
      if (baselineHeapMb === null) {
        throw new Error('Unable to read baseline heap usage from /performance/memory');
      }

      console.log(
        `[MemorySoak] baselineHeapMb=${baselineHeapMb.toFixed(2)} iterations=${ITERATIONS} command=${SOAK_COMMAND}`
      );

      for (let i = 0; i < ITERATIONS; i += 1) {
        const result = await harness.executeTool(
          'p1_terminal',
          {
            action: 'query',
            command: SOAK_COMMAND,
          },
          testAgentId,
          {
            timeout: 60000,
            reason: `Memory soak iteration ${i + 1}`,
          }
        );

        if (isToolError(result)) {
          throw new Error(
            `Memory soak iteration ${i + 1} failed: ${result.error || result.response || 'unknown'}`
          );
        }

        if ((i + 1) % 10 === 0) {
          const stats = await fetchMemoryStats(harness);
          const heapMb = getHeapUsedMb(stats);
          const snapshots = getSnapshotCount(stats);
          console.log(
            `[MemorySoak] iteration=${i + 1}/${ITERATIONS} heapMb=${
              heapMb !== null ? heapMb.toFixed(2) : 'n/a'
            } snapshots=${snapshots}`
          );
        }

        await sleep(250);
      }

      const endStats = await waitForSnapshots(harness, 2, SNAPSHOT_WAIT_TIMEOUT_MS);
      const finalHeapMb = getHeapUsedMb(endStats);
      if (finalHeapMb === null) {
        throw new Error('Unable to read final heap usage from /performance/memory');
      }

      const heapGrowthMb = finalHeapMb - baselineHeapMb;
      const snapshotCount = getSnapshotCount(endStats);
      console.log(
        `[MemorySoak] finalHeapMb=${finalHeapMb.toFixed(2)} growthMb=${heapGrowthMb.toFixed(
          2
        )} snapshots=${snapshotCount} thresholdMb=${ALLOWED_HEAP_GROWTH_MB}`
      );

      expect(heapGrowthMb).toBeLessThanOrEqual(ALLOWED_HEAP_GROWTH_MB);
    },
    TEST_TIMEOUT_MS
  );
});
