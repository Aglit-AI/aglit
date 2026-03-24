/// <reference types="jest" />

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as { ReadableStream?: typeof ReadableStream }).ReadableStream ??= ReadableStream;
(globalThis as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel ??= MessageChannel;

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { TaskSchedulerService } =
  require('./task-scheduler-service') as typeof import('./task-scheduler-service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { TaskSlackRelayService } =
  require('./task-slack-relay-service') as typeof import('./task-slack-relay-service');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { TaskSlackSocketModeService } =
  require('./task-slack-socket-mode-service') as typeof import('./task-slack-socket-mode-service');

const flushAsync = () => new Promise(resolve => setTimeout(resolve, 0));

describe('Slack Socket Mode dev integration parity', () => {
  const originalAppToken = process.env.AGLIT_SLACK_APP_TOKEN;
  const originalBotToken = process.env.AGLIT_SLACK_BOT_TOKEN;
  const originalEnabled = process.env.AGLIT_SLACK_SOCKET_MODE_ENABLED;

  afterEach(() => {
    jest.restoreAllMocks();

    if (originalAppToken === undefined) {
      delete process.env.AGLIT_SLACK_APP_TOKEN;
    } else {
      process.env.AGLIT_SLACK_APP_TOKEN = originalAppToken;
    }

    if (originalBotToken === undefined) {
      delete process.env.AGLIT_SLACK_BOT_TOKEN;
    } else {
      process.env.AGLIT_SLACK_BOT_TOKEN = originalBotToken;
    }

    if (originalEnabled === undefined) {
      delete process.env.AGLIT_SLACK_SOCKET_MODE_ENABLED;
    } else {
      process.env.AGLIT_SLACK_SOCKET_MODE_ENABLED = originalEnabled;
    }
  });

  it('matches webhook-dev task triggering behavior when events come through Socket Mode', async () => {
    process.env.AGLIT_SLACK_APP_TOKEN = 'xapp-dev-test';
    process.env.AGLIT_SLACK_BOT_TOKEN = 'xoxb-dev-test';

    const slackTask = {
      id: 'task-slack-dev-1',
      status: 'active',
      trigger: [{ type: 'webhook', eventType: 'slack.message_received' }],
    };

    const taskService = {
      listTasks: jest.fn(async () => [slackTask]),
    };
    const pendingUserMessageService = {
      hasWaiter: jest.fn(() => false),
      queue: jest.fn(),
    };

    const scheduler = new TaskSchedulerService(
      taskService as any,
      {} as any,
      {} as any,
      pendingUserMessageService as any,
      new TaskSlackRelayService() as any
    ) as any;

    const executeTask = jest.fn(async () => 'run-slack-dev-1');
    scheduler.executeTask = executeTask;

    const directWebhookResult = await scheduler.triggerWebhookEvent({
      eventType: 'slack.message_received',
      payload: {
        team_id: 'T123',
        bot_token: 'xoxb-dev-test',
        event: {
          type: 'message',
          channel: 'C123',
          ts: '1710000000.100',
          text: 'Need a quick summary',
          user: 'U123',
        },
      },
      headers: {},
      receivedAt: new Date().toISOString(),
    });

    expect(directWebhookResult).toEqual({ matchedTaskIds: ['task-slack-dev-1'] });
    await flushAsync();
    expect(executeTask).toHaveBeenCalledTimes(1);
    expect(executeTask.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        triggerSource: 'webhook',
        triggerEvent: expect.objectContaining({
          eventType: 'slack.message_received',
          payload: expect.objectContaining({
            team_id: 'T123',
            event: expect.objectContaining({
              type: 'message',
              channel: 'C123',
              text: 'Need a quick summary',
            }),
          }),
        }),
      })
    );

    executeTask.mockClear();

    const originalTriggerWebhookEvent = scheduler.triggerWebhookEvent.bind(scheduler);
    let socketModeResult: { matchedTaskIds: string[] } | null = null;
    jest.spyOn(scheduler, 'triggerWebhookEvent').mockImplementation(async (event: any) => {
      const result = await originalTriggerWebhookEvent(event);
      socketModeResult = result;
      return result;
    });

    const taskWebhookService = {
      getSlackSocketModeCredentials: jest.fn(async () => ({
        enabled: false,
        appToken: null,
        botToken: null,
      })),
    };
    const socketModeService = new TaskSlackSocketModeService(
      scheduler,
      taskWebhookService as any
    );
    const send = jest.fn();
    await socketModeService.handleSocketModeMessage(
      JSON.stringify({
        envelope_id: 'env-dev-1',
        type: 'events_api',
        payload: {
          team_id: 'T123',
          event: {
            type: 'message',
            channel: 'C123',
            ts: '1710000000.100',
            text: 'Need a quick summary',
            user: 'U123',
          },
        },
      }),
      { send }
    );

    expect(send).toHaveBeenCalledWith(JSON.stringify({ envelope_id: 'env-dev-1' }));
    expect(socketModeResult).toEqual({ matchedTaskIds: ['task-slack-dev-1'] });
    await flushAsync();
    expect(executeTask).toHaveBeenCalledTimes(1);
    expect(executeTask.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({
        triggerSource: 'webhook',
        triggerEvent: expect.objectContaining({
          eventType: 'slack.message_received',
          payload: expect.objectContaining({
            team_id: 'T123',
            bot_token: 'xoxb-dev-test',
            event: expect.objectContaining({
              type: 'message',
              channel: 'C123',
              text: 'Need a quick summary',
            }),
          }),
        }),
      })
    );
  });
});
