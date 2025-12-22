import fs from 'fs';
import os from 'os';
import path from 'path';

import { TestHarness } from '../helpers/tool-test-harness';

const REMOTE_WEBHOOK_PORT = process.env.REMOTE_WEBHOOK_PORT || '49120';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const expandHome = (value: string): string =>
  value.startsWith('~/') ? path.join(os.homedir(), value.slice(2)) : value;

const resolveUserDataPath = (): string => {
  if (process.env.AGLIT_USER_DATA_PATH) {
    return expandHome(process.env.AGLIT_USER_DATA_PATH);
  }
  const devPath = path.join(os.homedir(), '.aglit-ai-dev');
  const prodPath = path.join(os.homedir(), '.aglit-ai');
  if (fs.existsSync(path.join(devPath, 'remote-access', 'mappings.json'))) {
    return devPath;
  }
  if (fs.existsSync(path.join(prodPath, 'remote-access', 'mappings.json'))) {
    return prodPath;
  }
  return process.env.NODE_ENV === 'production' ? prodPath : devPath;
};

async function waitForTunnelUrl(agentId: string, timeoutMs = 15_000): Promise<string | null> {
  const started = Date.now();
  const mappingsPath = path.join(resolveUserDataPath(), 'remote-access', 'mappings.json');
  while (Date.now() - started < timeoutMs) {
    try {
      if (!fs.existsSync(mappingsPath)) {
        await sleep(500);
        continue;
      }
      const raw = await fs.promises.readFile(mappingsPath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, { tunnelUrl?: string }>;
      const entry = parsed?.[agentId];
      if (entry?.tunnelUrl) {
        return entry.tunnelUrl;
      }
    } catch {
      // ignore transient parse errors while file is being written
    }
    await sleep(500);
  }
  return null;
}

async function waitForRuns(
  baseUrl: string,
  taskId: string,
  timeoutMs = 10_000
): Promise<any[]> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const response = await fetch(`${baseUrl}/tasks/${encodeURIComponent(taskId)}/runs`);
    if (response.ok) {
      const payload = await response.json();
      if (Array.isArray(payload.runs) && payload.runs.length > 0) {
        return payload.runs;
      }
    }
    await sleep(500);
  }
  return [];
}

describe('Webhook task triggers', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let agentId: string | null = null;
  let taskId: string | null = null;
  let apiKey: string | null = null;

  beforeAll(async () => {
    harness = new TestHarness();
    serverAvailable = await harness.ensureServerAvailable();
  });

  afterAll(async () => {
    if (!serverAvailable) return;
    if (taskId) {
      await fetch(`${harness.baseUrl}/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
    }
    if (agentId) {
      await harness.deleteAgent(agentId);
    }
    await harness.cleanup();
  });

  it('executes tasks when webhook events arrive', async () => {
    if (!serverAvailable) {
      throw new Error('Server not available. Start with "pnpm run dev".');
    }

    const agent = await harness.createTestAgent({
      name: 'Webhook Trigger Agent',
      toolIds: [],
    });
    agentId = agent.id;

    const apiKeyResponse = await fetch(
      `${harness.baseUrl}/agents/${encodeURIComponent(agentId)}/api-keys`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'Webhook test key' }),
      }
    );
    if (!apiKeyResponse.ok) {
      throw new Error(`Failed to create API key: ${await apiKeyResponse.text()}`);
    }
    const apiKeyPayload = await apiKeyResponse.json();
    apiKey = apiKeyPayload.key;

    const taskResponse = await fetch(`${harness.baseUrl}/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Webhook Trigger Task',
        status: 'active',
        trigger: [
          {
            type: 'webhook',
            eventType: 'test.event',
            agentId,
          },
        ],
        sequence: {
          nodes: [
            {
              id: 'echo-1',
              type: 'call-tool',
              config: {
                toolId: 'p1_system_wait',
                arguments: {
                  seconds: 1,
                  reason: 'hello world',
                },
              },
            },
          ],
          edges: [],
        },
      }),
    });
    if (!taskResponse.ok) {
      throw new Error(`Failed to create task: ${await taskResponse.text()}`);
    }
    const taskPayload = await taskResponse.json();
    taskId = taskPayload.task?.id ?? null;
    if (!taskId) {
      throw new Error('Task creation did not return task id.');
    }

    const useLocalTunnel = process.env.AGLIT_TUNNEL_PROVIDER === 'local';
    let webhookBaseUrl = `http://127.0.0.1:${REMOTE_WEBHOOK_PORT}`;

    if (useLocalTunnel) {
      const configureResponse = await fetch(`${harness.baseUrl}/remote-access/configure`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId, type: 'public-chat' }),
      });
      if (!configureResponse.ok) {
        throw new Error(`Failed to configure remote access: ${await configureResponse.text()}`);
      }

      const tunnelUrl = await waitForTunnelUrl(agentId);
      if (!tunnelUrl) {
        throw new Error('Local tunnel URL not available. Check remote access mappings.');
      }
      webhookBaseUrl = tunnelUrl.replace(/\/$/, '');
    } else {
      const webhookHealth = await fetch(`http://127.0.0.1:${REMOTE_WEBHOOK_PORT}/health`);
      if (!webhookHealth.ok) {
        throw new Error('Remote webhook server not available. Ensure it is running.');
      }
    }

    const webhookUnauthed = await fetch(
      `${webhookBaseUrl}/remote-access/webhooks/test.event?agentId=${encodeURIComponent(agentId)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sample: 'payload' }),
      }
    );

    expect(webhookUnauthed.status).toBe(401);

    const webhookResponse = await fetch(
      `${webhookBaseUrl}/remote-access/webhooks/test.event?agentId=${encodeURIComponent(agentId)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': apiKey,
        },
        body: JSON.stringify({ sample: 'payload' }),
      }
    );

    if (!webhookResponse.ok) {
      throw new Error(`Webhook call failed: ${await webhookResponse.text()}`);
    }

    const webhookPayload = await webhookResponse.json();
    expect(webhookPayload.matchedTaskIds).toContain(taskId);

    const runs = await waitForRuns(harness.baseUrl, taskId);
    expect(runs.length).toBeGreaterThan(0);
    expect(runs[0].triggerSnapshot?.event?.eventType).toBe('test.event');

    const runDetailResponse = await fetch(
      `${harness.baseUrl}/tasks/${encodeURIComponent(taskId)}/runs/${encodeURIComponent(
        runs[0].id
      )}`
    );
    if (!runDetailResponse.ok) {
      throw new Error(`Failed to fetch run detail: ${await runDetailResponse.text()}`);
    }
    const runDetail = await runDetailResponse.json();
    const outputPreview = JSON.stringify(
      runDetail?.run?.actionSnapshot?.workflowContext?.results ?? {}
    );
    expect(outputPreview.toLowerCase()).toContain('hello world');
  });
});
