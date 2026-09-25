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
