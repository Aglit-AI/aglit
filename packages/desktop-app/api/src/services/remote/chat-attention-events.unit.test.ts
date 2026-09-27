import { container } from 'tsyringe';

import { publishChatAttention } from './chat-attention-events';
import { broadcastSessionEventGlobally } from '../chat/chat-orchestrator-service';

jest.mock('../chat/participant-viewed-updates', () => ({
  ParticipantViewedUpdates: jest.fn().mockImplementation(() => ({ recordUpdate: jest.fn() })),
}));
jest.mock('../chat/chat-orchestrator-service', () => ({
  broadcastSessionEventGlobally: jest.fn(),
}));

test('publishes task-created chat attention without browser push permission', async () => {
  const resolve = jest.spyOn(container, 'resolve').mockReturnValue({} as never);
  const persist = jest.fn().mockResolvedValue(undefined);
  try {
    const attention = await publishChatAttention(
      {
        type: 'task_created',
        title: 'Brian created task DEMO-10',
        body: 'Arkansas portal QA',
        data: {
          agentId: 'brian-agent',
          sessionId: 'brian-session',
          deviceId: 'brian-device',
          workspaceId: 'demo-workspace',
          taskId: 'task-10',
        },
      },
      undefined,
      persist,
      ['owner@aglit.ai']
    );

    expect(attention).toMatchObject({
      notificationType: 'task_created',
      attentionKind: 'open_window',
      agentId: 'brian-agent',
      sessionId: 'brian-session',
      deviceId: 'brian-device',
      workspaceId: 'demo-workspace',
    });
    expect(persist).toHaveBeenCalledWith(attention);
    expect(broadcastSessionEventGlobally).toHaveBeenCalledWith(
      'brian-session',
      'brian-agent',
      expect.objectContaining({ type: 'chat_attention', data: attention })
    );
  } finally {
    resolve.mockRestore();
  }
});
