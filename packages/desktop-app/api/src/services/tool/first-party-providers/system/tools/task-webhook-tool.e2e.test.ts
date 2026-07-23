import { TestHarness } from '@aglit-ai/testing';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitForRuns(baseUrl: string, taskId: string, timeoutMs = 10_000): Promise<any[]> {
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

const buildWebhookRequestTarget = (
  templateUrl: string
): { url: string; headers?: Record<string, string> } => {
  const parsed = new URL(templateUrl);
  const isLocalhost = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (isLocalhost) {
    return { url: parsed.toString() };
  }
  return { url: parsed.toString() };
};

describe('Webhook task triggers', () => {
  let harness: TestHarness;
  let serverAvailable = false;
  let taskId: string | null = null;
  let apiKey: string | null = null;

  beforeAll(async () => {
    harness = new TestHarness();
    try {
      serverAvailable = await harness.ensureServerAvailable({ timeoutMs: 15000, attempts: 2 });
    } catch (error: any) {
      serverAvailable = false;
      console.log('⚠️ Server not available - tests will be skipped (run pnpm run dev)');
      console.log(`   ${error?.message || error}`);
    }
  });

  afterAll(async () => {
    if (!serverAvailable) return;
    if (taskId) {
      await fetch(`${harness.baseUrl}/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
    }
    await harness.cleanup();
  });

  it('executes tasks when webhook events arrive', async () => {
    if (!serverAvailable) {
      console.log('⚠️ Server not available - skipping');
      return;
    }

    const apiKeyResult = await harness.executeTool(
      'p1_task',
      { action: 'create_api_key', name: `Webhook test key ${Date.now()}` },
      'root-agent'
    );
    if (!apiKeyResult.success) {
      throw new Error(`Failed to create API key: ${apiKeyResult.error}`);
    }
    const apiKeyData = (apiKeyResult.rawResult?._meta?.result ?? {}) as { key?: { key?: string } };
    apiKey = apiKeyData.key?.key ?? null;
    if (!apiKey) {
      console.log('⚠️ No webhook API key available - skipping');
      return;
    }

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
          },
        ],
        sequence: {
          tool: {
            id: 'echo-1',
            type: 'call-tool',
            config: {
              toolId: 'p1_system',
              arguments: {
                action: 'wait',
                seconds: 1,
                x_aglit_ai_tool_reason: 'Webhook says: {{results.webhook.payload.message}}',
              },
            },
          },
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

    const enableResult = await harness.executeTool(
      'p1_task',
      { action: 'enable_webhook' },
      'root-agent'
    );
    if (!enableResult.success) {
      throw new Error(`Failed to configure webhook access: ${enableResult.error}`);
    }
    const enableData = (enableResult.rawResult?._meta?.result ?? {}) as { webhookUrl?: string };
    const webhookTemplate = enableData?.webhookUrl;
    if (typeof webhookTemplate !== 'string' || webhookTemplate.length === 0) {
      throw new Error('Webhook URL not returned from configure endpoint.');
    }

    const webhookUrl = webhookTemplate.replace('{eventType}', 'test.event');
    const target = buildWebhookRequestTarget(webhookUrl);

    const webhookUnauthed = await fetch(target.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(target.headers ?? {}),
      },
      body: JSON.stringify({ sample: 'payload' }),
    });

    expect(webhookUnauthed.status).toBe(401);

    const webhookPayloadInput = {
      message: 'Hello from webhook',
      ticketId: 'TKT-3412',
    };

    const webhookResponse = await fetch(target.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey,
        ...(target.headers ?? {}),
      },
      body: JSON.stringify(webhookPayloadInput),
    });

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
    const results = runDetail?.run?.actionSnapshot?.workflowContext?.results ?? {};
    const echoResult = results['echo-1'] ?? {};
    const echoReason = (echoResult?._meta?.result?.reason ?? '') as string;
    expect(echoReason).toContain(webhookPayloadInput.message);
    expect(results?.webhook?.payload?.ticketId).toBe(webhookPayloadInput.ticketId);

    const disableResult = await harness.executeTool(
      'p1_task',
      { action: 'disable_webhook' },
      'root-agent'
    );
    if (!disableResult.success) {
      throw new Error(`Failed to disable webhook: ${disableResult.error}`);
    }

    const webhookDisabled = await fetch(target.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': apiKey,
        ...(target.headers ?? {}),
      },
      body: JSON.stringify({ sample: 'payload' }),
    });
    expect(webhookDisabled.status).toBe(404);
  });
});
