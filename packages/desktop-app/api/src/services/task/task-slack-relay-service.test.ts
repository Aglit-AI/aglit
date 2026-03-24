/// <reference types="jest" />

import {
  TaskSlackRelayService,
  markdownToSlackBlocks,
} from './task-slack-relay-service';

describe('TaskSlackRelayService', () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  it('parses Slack inbound message payloads for webhook events', () => {
    const service = new TaskSlackRelayService();

    const inbound = service.parseInboundMessage({
      eventType: 'slack.message_received',
      payload: {
        channel: 'C123',
        thread_ts: '1710000000.100',
        text: 'Please summarize this thread.',
        team_id: 'T99',
        user: 'U111',
        bot_token: 'xoxb-token',
      },
      headers: {},
      receivedAt: new Date().toISOString(),
    });

    expect(inbound).toEqual(
      expect.objectContaining({
        eventType: 'slack.message_received',
        channelId: 'C123',
        threadTs: '1710000000.100',
        text: 'Please summarize this thread.',
        teamId: 'T99',
        userId: 'U111',
        botToken: 'xoxb-token',
      })
    );
  });

  it('converts markdown into Slack-friendly blocks', () => {
    const blocks = markdownToSlackBlocks(
      ['## Summary', '', '- First item', '- Second item', '', '```ts', 'const x = 1;', '```'].join(
        '\n'
      )
    );

    expect(blocks.length).toBeGreaterThan(1);
    expect(blocks[0]?.type).toBe('section');
    expect(blocks[0]?.text?.text).toContain('*Summary*');
    expect(blocks.some(block => block.text.text.includes('• First item'))).toBe(true);
    expect(blocks.some(block => block.text.text.includes('```'))).toBe(true);
  });

  it('posts session messages to Slack using relay target metadata', async () => {
    const service = new TaskSlackRelayService();

    service.bindInboundToSession(
      {
        eventType: 'slack.message_received',
        text: 'incoming',
        channelId: 'C123',
        threadTs: '1710000000.100',
        botToken: 'xoxb-test',
      },
      'session-1'
    );

    const fetchMock = jest.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true }),
    })) as unknown as typeof fetch;
    global.fetch = fetchMock;

    const result = await service.postSessionMessage('session-1', '## Done\nCompleted the request.');

    expect(result.sent).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = (fetchMock as unknown as jest.Mock).mock.calls[0] as [
      string,
      RequestInit | undefined,
    ];
    expect(init?.method).toBe('POST');
    const body = JSON.parse(String(init?.body ?? '{}'));
    expect(body.channel).toBe('C123');
    expect(body.thread_ts).toBe('1710000000.100');
    expect(Array.isArray(body.blocks)).toBe(true);
  });
});
