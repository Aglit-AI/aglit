import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const workerPaths = [
  path.resolve(__dirname, '../public/aglit-web-push-sw.js'),
  path.resolve(__dirname, '../../desktop-app/public/aglit-web-push-sw.js'),
];

const buildNotificationUrl = (workerPath: string, data: Record<string, unknown>): string => {
  const source = fs.readFileSync(workerPath, 'utf8');
  const context = {
    URL,
    encodeURIComponent,
    console: { warn: jest.fn() },
    input: data,
    result: '',
    self: {
      addEventListener: jest.fn(),
      clients: { matchAll: jest.fn() },
      location: { origin: 'https://console.aglit.ai' },
      registration: {},
    },
  };
  vm.runInNewContext(`${source}\nresult = buildNotificationUrl(input);`, context);
  return context.result;
};

describe.each(workerPaths)('notification routing in %s', workerPath => {
  it('translates a native scoped deep link to the exact remote web session route', () => {
    expect(
      buildNotificationUrl(workerPath, {
        deepLink: 'aglit-ai://employees/device%201/chats/session%2F1?taskId=task-1&ticketId=AGLE-1',
        agentId: 'child-agent',
        sessionId: 'wrong-session',
      })
    ).toBe('/employees/device%201/chats/session%2F1?taskId=task-1&ticketId=AGLE-1');
  });

  it('clicks a created-task notification into its reserved session before the task starts', async () => {
    const handlers: Record<string, (event: any) => void> = {};
    const openWindow = jest.fn(async () => undefined);
    const close = jest.fn();
    const notification = {
      type: 'task_created',
      title: 'Created task',
      data: {
        eventId: 'created-event',
        deepLink: 'aglit-ai://employees/employee-device/chats/reserved-session?taskId=draft-task',
        sessionId: 'creating-session',
        agentId: 'employee-agent',
      },
    };
    const showNotification = jest.fn(async (_title: string, _options: any) => undefined);
    const context = {
      URL,
      encodeURIComponent,
      console: { warn: jest.fn() },
      fetch: jest.fn(async () => ({ ok: true, json: async () => ({ notification }) })),
      self: {
        addEventListener: (type: string, handler: (event: any) => void) => {
          handlers[type] = handler;
        },
        clients: { matchAll: jest.fn(async () => []), openWindow },
        location: { origin: 'https://console.aglit.ai' },
        registration: { showNotification },
      },
    };
    vm.runInNewContext(fs.readFileSync(workerPath, 'utf8'), context);
    let pushed: Promise<unknown> | undefined;
    handlers.push({
      data: { json: () => notification },
      waitUntil: (work: Promise<unknown>) => {
        pushed = work;
      },
    });
    await pushed;
    expect(showNotification).toHaveBeenCalledTimes(1);
    let clicked: Promise<unknown> | undefined;
    handlers.notificationclick({
      notification: {
        close,
        data: showNotification.mock.calls[0][1].data,
      },
      waitUntil: (work: Promise<unknown>) => {
        clicked = work;
      },
    });
    await clicked;
    expect(close).toHaveBeenCalledTimes(1);
    expect(openWindow).toHaveBeenCalledWith(
      'https://console.aglit.ai/employees/employee-device/chats/reserved-session?taskId=draft-task'
    );
  });

  it('builds the scoped route from payload identifiers before using the legacy agent route', () => {
    expect(
      buildNotificationUrl(workerPath, {
        deepLink: 'aglit-ai://session/child-agent/session-1',
        deviceId: 'device-1',
        workspaceId: 'workspace-1',
        agentId: 'child-agent',
        sessionId: 'session-1',
      })
    ).toBe('/employees/device-1/chats/session-1');
  });
});
