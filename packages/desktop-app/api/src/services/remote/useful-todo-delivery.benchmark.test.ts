import 'reflect-metadata';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, type Browser } from 'playwright';
import { container } from 'tsyringe';
import { createToolPresentation, type PushNotificationPayload } from '@aglit-ai/types';

import { PushNotificationService } from './push-notification-service';
import { PathManager } from '../../utils/path-manager';
import { FileStorageManager } from '../core/file-storage-manager';
import { SessionTodoService } from '../chat/session-todo-service';
import { TodoTool } from '../tool/first-party-providers/system/tools/todo-tool';
import {
  closeApprovalNotificationCaptureBrowser,
  createApprovalNotificationPreview,
  createToolPreviewCapturePage,
} from '../agent/approval-notification-preview';
import { createPushNotificationManagementWorker } from '../../../../../public-api/src/worker/push-notification-management-worker';
import { createInMemoryKV } from '../../../../../public-api/src/worker/__tests__/helpers/in-memory-kv';

// Capture session fanout/timeline instead of attaching to a live user's chat.
// Notification production, persistence, preview renderer and relay worker stay real.
jest.mock('../chat/chat-orchestrator-service', () => ({
  broadcastSessionEventGlobally: jest.fn(),
  emitEventToSession: jest.fn(),
}));
jest.mock('../chat/assistant-message-delivery', () => ({
  deliverAssistantTimelineMessage: jest.fn(() => ({ id: 'captured-timeline-card' })),
}));

const agentId = 'synthetic-benchmark-agent';
const sessionId = 'synthetic-benchmark-session';
const scope = {
  agentName: 'Benchmark',
  deviceId: 'synthetic-source-device',
  workspaceId: 'synthetic-workspace',
};
const directory =
  process.env.AGLIT_USEFUL_TODO_PROOF_DIR ||
  fs.mkdtempSync(path.join(os.tmpdir(), 'useful-todo-benchmark-'));
const records: unknown[] = [];
const record = (name: string, input: unknown, expected: unknown, actual: unknown) =>
  records.push({ name, input, expected, actual });
let browser: Browser;
let root: string;
let service: PushNotificationService;
let services: PushNotificationService[];
let storage: ReturnType<typeof createStorage>;
let kv: ReturnType<typeof createInMemoryKV>;
let deliveries: Array<{ recipient: string; payload: PushNotificationPayload }>;
let requests: Array<{ method: string; path: string; body?: unknown; status: number }>;
let failNextDelivery = false;
const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };

function createStorage() {
  const values = new Map<string, unknown>();
  return {
    get: async (ns: string, key: string) => values.get(`${ns}:${key}`) ?? null,
    put: async (ns: string, key: string, value: unknown) => {
      values.set(`${ns}:${key}`, value);
    },
    delete: async (ns: string, key: string) => {
      values.delete(`${ns}:${key}`);
    },
    list: async (ns: string, prefix: string) =>
      [...values.keys()]
        .filter(key => key.startsWith(`${ns}:${prefix}`))
        .map(key => key.slice(ns.length + 1)),
    getFullFilePath: (segments: string[]) => {
      const file = path.join(root, ...segments);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      return file;
    },
  };
}

function createService() {
  const owner = new PushNotificationService(storage as any);
  services.push(owner);
  return owner;
}

beforeAll(async () => {
  fs.mkdirSync(directory, { recursive: true });
  browser = await chromium.launch({ channel: 'chrome', headless: true });
}, 20000);

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'useful-todo-case-'));
  storage = createStorage();
  services = [];
  service = createService();
  kv = createInMemoryKV();
  deliveries = [];
  requests = [];
  failNextDelivery = false;
  process.env.AGLIT_PUSH_RELAY_URL = 'https://capture.aglit.invalid';
  process.env.AGLIT_PUSH_DELIVERY_MODE = 'relay';
  delete process.env.AGLIT_USE_SIMCTL_PUSH;
  delete process.env.AGLIT_MANAGED_DEVICE_ID;
  delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
  jest.spyOn(PathManager, 'getUserDataPath').mockReturnValue(root);
  jest.spyOn(PathManager, 'getHelperLogDirectory').mockReturnValue(path.join(root, 'logs'));
  container.registerInstance(FileStorageManager, storage as any);
  for (const recipient of ['alice', 'bob', 'outsider']) {
    const deviceId = `${recipient}-web`;
    await kv.put(`push-user-devices:${recipient}`, JSON.stringify([deviceId]));
    await kv.put(
      `push-device:${recipient}:${deviceId}`,
      JSON.stringify({
        deviceId,
        userEmail: `${recipient}@example.test`,
        platform: 'web',
        service: 'webpush',
        pushToken: `https://${recipient}.invalid/push`,
        status: 'active',
        webPushKeys: { p256dh: 'synthetic', auth: 'synthetic' },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })
    );
  }
  const app = createPushNotificationManagementWorker({
    requireAuth: async (c, next) => {
      c.set('authenticatedUser', { id: 'alice', email: 'alice@example.test' });
      await next();
    },
    hashToken: async value => `test-hash-${value}`,
    generateDeviceId: () => 'synthetic',
    getExistingCreatedAt: async () => null,
    // Fixture roster grants Alice/Bob only. This does not benchmark real account auth.
    resolveAuthorizedNotificationRecipients: async (_env, _user, emails) => {
      const selected = emails?.length ? emails : ['alice@example.test'];
      return selected.every(email => ['alice@example.test', 'bob@example.test'].includes(email))
        ? selected.map(email => ({ userId: email.split('@')[0], email }))
        : [];
    },
    resolveFcmServiceAccount: () => null,
    resolveWebPushPublicKey: () => 'synthetic',
    buildAPNsPayload: () => {
      throw new Error('Native transport forbidden');
    },
    sendAPNsNotification: async () => {
      throw new Error('APNs forbidden');
    },
    sendFcmNotification: async () => {
      throw new Error('FCM forbidden');
    },
    sendWebPushNotification: async (_env, endpoint, payload) => {
      if (failNextDelivery) {
        failNextDelivery = false;
        return { success: false, error: 'captured transport unavailable' };
      }
      deliveries.push({
        recipient: new URL(endpoint).hostname.split('.')[0],
        payload: structuredClone(payload!),
      });
      return { success: true, statusCode: 201 };
    },
    pushDevicePrefix: 'push-device:',
    pushUserDevicesPrefix: 'push-user-devices:',
    pushTokenToDevicePrefix: 'push-token:',
    pushLatestNotificationPrefix: 'push-latest-notification:',
  });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin !== 'https://capture.aglit.invalid' || !url.pathname.startsWith('/api/users/'))
      throw new Error(`External network forbidden: ${url.origin}`);
    const route = url.pathname.replace('/api/users', '') + url.search;
    const response = await app.request(route, init, { PUSH_DEVICES: kv });
    requests.push({
      method: init?.method || 'GET',
      path: route,
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      status: response.status,
    });
    return response;
  }) as typeof fetch;
});

afterEach(async () => {
  try {
    // Flush the service's existing asynchronous audit queue before removing fixtures.
    await Promise.all((services || []).map(owner => (owner as any).notificationAuditWrite));
    if (service)
      records.push({
        kind: 'observation',
        name: expect.getState().currentTestName,
        deliveries,
        requests,
      });
  } finally {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
    container.clearInstances();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

afterAll(async () => {
  try {
    fs.writeFileSync(
      path.join(directory, 'cases.json'),
      JSON.stringify(
        records,
        (key, value) => (key === 'notificationActionToken' ? '[redacted synthetic token]' : value),
        2
      )
    );
  } finally {
    await Promise.allSettled([browser?.close(), closeApprovalNotificationCaptureBrowser()]);
    for (const key of [
      'AGLIT_PUSH_RELAY_URL',
      'AGLIT_PUSH_DELIVERY_MODE',
      'AGLIT_USE_SIMCTL_PUSH',
      'AGLIT_MANAGED_DEVICE_ID',
      'AGLIT_REMOTE_ACCESS_DEVICE_ID',
    ]) {
      if (originalEnv[key] === undefined) delete process.env[key];
      else process.env[key] = originalEnv[key];
    }
    if (!process.env.AGLIT_USEFUL_TODO_PROOF_DIR)
      fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('human setup produces one actionable, scoped notification and suppresses duplicate/restart copies', async () => {
  const summary =
    'Sign in directly in the owned Google tab, then reply “signed in” so the invitation test can continue.';
  const send = (owner: PushNotificationService) =>
    owner.sendTaskClarificationRequiredNotification(
      'synthetic-token',
      agentId,
      sessionId,
      summary,
      {
        ...scope,
        taskId: 'setup-task',
        taskName: 'Verify invitation',
        taskTicketId: 'TEST-1',
        allowedNotificationRecipientEmails: ['alice@example.test'],
        followUpSuggestions: ['Signed in'],
      }
    );
  await Promise.all([send(service), send(createService())]);
  await send(createService());
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0]).toMatchObject({
    recipient: 'alice',
    payload: {
      type: 'task_clarification_required',
      actionable: true,
      category: 'session_reply',
      body: summary,
      data: {
        deepLink:
          'aglit-ai://employees/synthetic-source-device/chats/synthetic-benchmark-session?taskId=setup-task&ticketId=TEST-1',
        notificationActionAllowed: ['reply'],
      },
    },
  });
  record(
    'useful setup + concurrent/restart dedup',
    { summary, recipient: 'alice@example.test', calls: 3 },
    { deliveries: 1, recipient: 'alice', actionable: true },
    { deliveries, requests }
  );
});

test('routine progress obeys disabled update preference and bare completion metadata stays silent', async () => {
  await kv.put('push-preferences:alice', JSON.stringify({ taskUpdates: false }));
  await service.sendTaskUpdatedNotification('synthetic-token', agentId, 'routine', {
    ...scope,
    taskName: 'Inspecting test output',
    status: 'active',
    sessionId,
    allowedNotificationRecipientEmails: ['alice@example.test'],
  });
  const afterProgress = structuredClone(requests);
  await service.sendTaskUpdatedNotification('synthetic-token', agentId, 'routine', {
    ...scope,
    taskName: 'Inspecting test output',
    status: 'completed',
    sessionId,
    allowedNotificationRecipientEmails: ['alice@example.test'],
  });
  expect(deliveries).toHaveLength(0);
  expect(requests).toEqual(afterProgress);
  record(
    'routine noise + unsupported completion',
    { taskUpdates: false, statuses: ['active', 'completed'], finalMessage: null, image: null },
    { deliveries: 0, completionRequests: 0 },
    { deliveries, requests }
  );
});

test('command approval uses the real renderer without clipped command text', async () => {
  const command = [
    'pnpm test:focused --',
    '  packages/desktop-app/api/src/services/remote/',
    '  useful-todo-delivery.benchmark.test.ts --runInBand',
  ].join('\n');
  const execution = {
    id: 'command-proof',
    toolName: 'p1_terminal',
    arguments: { action: 'type', text: command },
    result: null,
    isError: false,
    timestamp: new Date(),
    filePath: '',
    presentation: createToolPresentation({
      toolName: 'p1_terminal',
      displayName: 'Terminal',
      actionLabel: 'Run focused checks',
    }),
  };
  const recordingBrowser = {
    newContext: (options: Parameters<Browser['newContext']>[0]) =>
      browser.newContext({
        ...options,
        ...(process.env.AGLIT_USEFUL_TODO_RECORD_VIDEO === '1'
          ? {
              deviceScaleFactor: 1,
              screen: { width: 390, height: 900 },
              recordVideo: { dir: directory, size: { width: 390, height: 900 } },
            }
          : {}),
      }),
  } as Browser;
  const page = await createToolPreviewCapturePage(recordingBrowser, {
    execution,
    phase: 'request',
    approvalRequest: 'Approve this focused local test command.',
  });
  const video = page.video();
  let visible: string;
  try {
    const preview = page.locator('#tool-preview-capture');
    visible = await preview.innerText();
    expect(visible).toContain('useful-todo-delivery.benchmark.test.ts --runInBand');
    const commandNode = preview
      .locator('div[title]')
      .filter({ hasText: 'useful-todo-delivery.benchmark.test.ts --runInBand' });
    expect(await commandNode.count()).toBe(1);
    expect(await commandNode.textContent()).toBe(command);
    const geometry = await commandNode.evaluate(node => {
      const text = node.getBoundingClientRect();
      const clippingAncestors: string[] = [];
      for (let parent = node; parent; parent = parent.parentElement!) {
        const bounds = parent.getBoundingClientRect();
        if (
          text.left < bounds.left - 2 ||
          text.right > bounds.right + 2 ||
          text.top < bounds.top - 2 ||
          text.bottom > bounds.bottom + 2 ||
          parent.scrollWidth > parent.clientWidth + 2 ||
          parent.scrollHeight > parent.clientHeight + 2
        )
          clippingAncestors.push(parent.tagName);
        if (parent.id === 'tool-preview-capture') break;
      }
      return { width: text.width, height: text.height, clippingAncestors };
    });
    expect(geometry.width).toBeGreaterThan(0);
    expect(geometry.height).toBeGreaterThan(0);
    expect(geometry.clippingAncestors).toEqual([]);
    await preview.screenshot({ path: path.join(directory, 'command-preview.png') });
    await page.mouse.move(150, 120);
    await page.waitForTimeout(300);
  } finally {
    await page.context().close();
  }
  if (video) await video.saveAs(path.join(directory, 'command-preview.webm'));
  const image = await createApprovalNotificationPreview({
    agentId,
    sessionId,
    sessionPath: path.join(root, 'agents', agentId, 'sessions', sessionId),
    toolExecutionId: 'command-proof',
    execution,
    approvalRequest: 'Approve this focused local test command.',
  });
  expect(image).toBeTruthy();
  await service.sendToolApprovalNotification(
    'synthetic-token',
    agentId,
    sessionId,
    'command-proof',
    {
      ...scope,
      approvalRequest: 'Approve this focused local test command.',
      toolName: 'Terminal',
      toolArgs: command,
      approvalImage: image!,
    }
  );
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0].payload.body).toContain(
    'useful-todo-delivery.benchmark.test.ts --runInBand'
  );
  expect(deliveries[0].payload.data?.notificationActionAllowed).toEqual(['approve', 'reject']);
  expect(deliveries[0].payload.imageUrl).toBe(image);
  const relative = image!.split(`/${sessionId}/`)[1];
  fs.copyFileSync(
    path.join(root, 'agents', agentId, 'sessions', sessionId, relative),
    path.join(directory, 'command-notification.png')
  );
  record(
    'readable command approval',
    { command },
    { deliveries: 1, commandUnclipped: true, scopedImage: true },
    { visible, deliveries, requests }
  );
}, 30000);

test('recipient fanout remains separate and denies outsider delivery', async () => {
  for (const recipient of ['alice', 'bob', 'outsider']) {
    await service.sendTodoCompletedNotification(
      'synthetic-token',
      agentId,
      `${sessionId}-${recipient}`,
      {
        ...scope,
        todoId: `todo-${recipient}`,
        todoContent: `Review ${recipient}'s artifact`,
        completionSummary: `${recipient} artifact verified`,
        imageUrl: `/session-assets/${agentId}/${sessionId}-${recipient}/proof.png`,
        allowedNotificationRecipientEmails: [`${recipient}@example.test`],
      }
    );
  }
  expect(deliveries.map(item => item.recipient)).toEqual(['alice', 'bob']);
  expect(deliveries[0].payload.body).not.toContain('bob');
  expect(deliveries[1].payload.body).not.toContain('alice');
  expect(deliveries[0].payload.imageUrl).toBe(
    `/session-assets/${agentId}/${sessionId}-alice/proof.png`
  );
  expect(deliveries[1].payload.imageUrl).toBe(
    `/session-assets/${agentId}/${sessionId}-bob/proof.png`
  );
  expect(requests.at(-1)?.status).toBe(403);
  record(
    'recipient isolation',
    { recipients: ['alice', 'bob', 'outsider'] },
    { deliveries: ['alice', 'bob'], outsiderStatus: 403 },
    { deliveries, requests }
  );
});

test('failed captured delivery is retryable without a false success', async () => {
  failNextDelivery = true;
  const send = () =>
    service.sendTodoCompletedNotification('synthetic-token', agentId, sessionId, {
      ...scope,
      todoId: 'retry',
      todoContent: 'Verify retry',
      completionSummary: 'Verified retry',
      allowedNotificationRecipientEmails: ['alice@example.test'],
    });
  const first = await send();
  expect(first.every(item => !item.success)).toBe(true);
  const second = await send();
  expect(second.some(item => item.success)).toBe(true);
  expect(deliveries).toHaveLength(1);
  record(
    'delivery failure + retry',
    { failure: 'captured transport unavailable' },
    { firstSuccess: false, retrySuccess: true, deliveries: 1 },
    { first, second, deliveries }
  );
});

test('unproven completion remains pending; inspected synthetic renderer screenshot completes and delivers its image', async () => {
  const sessionPath = path.join(root, 'agents', agentId, 'sessions', sessionId);
  fs.mkdirSync(sessionPath, { recursive: true });
  const todos = new SessionTodoService({ getSessionPath: () => sessionPath } as any);
  const { item } = await todos.addTodo(agentId, sessionId, 'Inspect focused command preview');
  const executions: any[] = [];
  const history = { getConversationById: async () => ({ toolExecutions: executions }) };
  const tool = new TodoTool(todos, history as any, undefined, details =>
    service
      .sendTodoCompletedNotification('synthetic-token', details.agentId, details.sessionId, {
        ...scope,
        ...details,
        allowedNotificationRecipientEmails: ['alice@example.test'],
      })
      .then(() => {})
  );
  const context = { agentId, sessionId, id: 'complete-test' } as any;
  const rejected = await tool.execute(
    {
      action: 'mark_done',
      todoId: item.id,
      completionSummary: 'Done',
      proof: { toolExecutionId: 'missing-proof' },
    } as any,
    context
  );
  expect(rejected.isError).toBe(true);
  expect((await todos.getItem(agentId, sessionId, item.id))?.status).toBe('pending');
  expect(deliveries).toHaveLength(0);
  const execution = {
    id: 'inspected-command',
    toolName: 'p1_terminal',
    arguments: { action: 'snapshot' },
    input: { action: 'snapshot' },
    result: { output: 'Synthetic fixture: inspected output preview' },
    metadata: { result: { output: 'Synthetic fixture: inspected output preview' } },
    isError: false,
    timestamp: new Date(),
    filePath: '',
    presentation: createToolPresentation({
      toolName: 'p1_terminal',
      displayName: 'Terminal',
      actionLabel: 'Inspect focused output',
    }),
    toolExecutionContext: { status: 'completed' },
  };
  const page = await createToolPreviewCapturePage(browser, { execution, phase: 'response' });
  const imageUri = `/session-assets/${agentId}/${sessionId}/proof.png`;
  try {
    expect(await page.locator('#tool-preview-capture').innerText()).toContain(
      'Synthetic fixture: inspected output preview'
    );
    await page
      .locator('#tool-preview-capture')
      .screenshot({ path: path.join(sessionPath, 'proof.png') });
  } finally {
    await page.context().close();
  }
  executions.push({
    ...execution,
    result: { screenshotPath: imageUri },
    metadata: { sessionAssetUri: imageUri },
  });
  const accepted = await tool.execute(
    {
      action: 'mark_done',
      todoId: item.id,
      completionSummary: 'Inspected the synthetic focused-output preview.',
      proof: { toolExecutionId: 'inspected-command' },
    } as any,
    context
  );
  expect(accepted.isError).not.toBe(true);
  expect((await todos.getItem(agentId, sessionId, item.id))?.status).toBe('completed');
  expect(deliveries).toHaveLength(1);
  expect(deliveries[0].payload.imageUrl).toBe(imageUri);
  fs.copyFileSync(
    path.join(sessionPath, 'proof.png'),
    path.join(directory, 'completion-proof.png')
  );
  record(
    'completion state + inspected image delivery',
    { todo: item.content, missingProof: 'missing-proof', inspectedProof: 'inspected-command' },
    { rejectedState: 'pending', acceptedState: 'completed', deliveries: 1, imageUri },
    { rejected, accepted, persisted: await todos.getItem(agentId, sessionId, item.id), deliveries }
  );
}, 30000);
