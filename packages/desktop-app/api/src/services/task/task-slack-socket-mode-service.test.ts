/// <reference types="jest" />

import { ReadableStream } from 'node:stream/web';
import { MessageChannel, MessagePort } from 'node:worker_threads';

(globalThis as { ReadableStream?: typeof ReadableStream }).ReadableStream ??= ReadableStream;
(globalThis as { MessagePort?: typeof MessagePort }).MessagePort ??= MessagePort;
(globalThis as { MessageChannel?: typeof MessageChannel }).MessageChannel ??= MessageChannel;

import { TaskSlackSocketModeService } from './task-slack-socket-mode-service';

describe('TaskSlackSocketModeService', () => {
  const originalAppToken = process.env.AGLIT_SLACK_APP_TOKEN;
  const originalBotToken = process.env.AGLIT_SLACK_BOT_TOKEN;
  const originalEnabled = process.env.AGLIT_SLACK_SOCKET_MODE_ENABLED;

  afterEach(() => {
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

  it('acks envelope and forwards message events to task scheduler', async () => {
    process.env.AGLIT_SLACK_APP_TOKEN = 'xapp-test';
    process.env.AGLIT_SLACK_BOT_TOKEN = 'xoxb-test';

    const triggerWebhookEvent = jest.fn(async () => ({ matchedTaskIds: [] }));
    const taskWebhookService = {
      getSlackSocketModeCredentials: jest.fn(async () => ({
        enabled: false,
        appToken: null,
        botToken: null,
      })),
    };
    const service = new TaskSlackSocketModeService(
      { triggerWebhookEvent } as any,
      taskWebhookService as any
    );

    const send = jest.fn();

    await service.handleSocketModeMessage(
      JSON.stringify({
        envelope_id: 'env-1',
        type: 'events_api',
        payload: {
          team_id: 'T123',
          event: {
            type: 'message',
            channel: 'C123',
            thread_ts: '1710000000.100',
            text: 'hello from socket mode',
            user: 'U123',
          },
        },
      }),
      { send }
    );

    expect(send).toHaveBeenCalledWith(JSON.stringify({ envelope_id: 'env-1' }));
    expect(triggerWebhookEvent).toHaveBeenCalledTimes(1);
    expect(triggerWebhookEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'slack.message_received',
        payload: expect.objectContaining({
          team_id: 'T123',
          bot_token: 'xoxb-test',
          event: expect.objectContaining({
            type: 'message',
            text: 'hello from socket mode',
          }),
        }),
      })
    );
  });

  it('acks non-message envelopes without triggering task scheduler', async () => {
    process.env.AGLIT_SLACK_APP_TOKEN = 'xapp-test';

    const triggerWebhookEvent = jest.fn(async () => ({ matchedTaskIds: [] }));
    const taskWebhookService = {
      getSlackSocketModeCredentials: jest.fn(async () => ({
        enabled: false,
        appToken: null,
        botToken: null,
      })),
    };
    const service = new TaskSlackSocketModeService(
      { triggerWebhookEvent } as any,
      taskWebhookService as any
    );

    const send = jest.fn();

    await service.handleSocketModeMessage(
      JSON.stringify({
        envelope_id: 'env-2',
        type: 'events_api',
        payload: {
          event: {
            type: 'reaction_added',
          },
        },
      }),
      { send }
    );

    expect(send).toHaveBeenCalledWith(JSON.stringify({ envelope_id: 'env-2' }));
    expect(triggerWebhookEvent).not.toHaveBeenCalled();
  });
});
