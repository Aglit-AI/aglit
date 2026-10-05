import { createPendingChatMessageHandler } from './pending-chat-message-handler';

const setup = () => {
  const executeTool = jest.fn().mockResolvedValue({ isError: false });
  const resumePausedSession = jest.fn().mockReturnValue({ resumed: false });
  const deps = {
    decrypt: jest.fn().mockReturnValue(true),
    resolveAgentId: jest.fn().mockReturnValue('recipient'),
    executeTool,
    resumePausedSession,
  };
  const res = { status: jest.fn(), json: jest.fn() };
  res.status.mockReturnValue(res);
  const req = {
    params: { sessionId: 'existing-chat' },
    query: {},
    body: {
      message: ' Full message\n\nSecond paragraph. ',
      agentId: 'recipient',
      userEmail: 'forged@example.com',
    },
    remoteUser: { email: 'allen@aglit.ai' },
  };
  return { deps, req, res, handler: createPendingChatMessageHandler(deps) };
};

it('queues the complete composer turn through the canonical agent chat tool with verified identity', async () => {
  const { deps, req, res, handler } = setup();
  await handler(req as any, res as any);
  expect(deps.executeTool).toHaveBeenCalledTimes(1);
  expect(deps.executeTool).toHaveBeenCalledWith(
    'p1_chat',
    {
      action: 'queue_message',
      agent_id: 'recipient',
      session_id: 'existing-chat',
      message: 'Full message\n\nSecond paragraph.',
      resume_inactive_session: true,
      focus: false,
    },
    expect.objectContaining({
      hiddenFromConversation: true,
      metadata: {
        userInitiated: true,
        remoteAuth: { userEmail: 'allen@aglit.ai' },
      },
    })
  );
  expect(res.json).toHaveBeenCalledWith({
    success: true,
    sessionId: 'existing-chat',
    queued: true,
    resumed: false,
  });
});

it.each(['empty', 'missing-session', 'unknown-chat', 'decrypt-denied'])(
  'rejects %s before accepting any message',
  async (failure) => {
    const { deps, req, res, handler } = setup();
    if (failure === 'empty') req.body.message = ' ';
    if (failure === 'missing-session') req.params.sessionId = '';
    if (failure === 'unknown-chat')
      deps.resolveAgentId.mockReturnValue(null as any);
    if (failure === 'decrypt-denied') deps.decrypt.mockReturnValue(false);
    await handler(req as any, res as any);
    expect(deps.executeTool).not.toHaveBeenCalled();
    expect(deps.resumePausedSession).not.toHaveBeenCalled();
  }
);

it('does not return a queue receipt or resume when the canonical tool rejects the chat', async () => {
  const { deps, req, res, handler } = setup();
  deps.executeTool.mockResolvedValue({ isError: true });
  await handler(req as any, res as any);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(deps.resumePausedSession).not.toHaveBeenCalled();
});
