import { attachSessionResourceLink } from './session-resource-links';
import { shapeBrowserReadResponse } from './first-party-providers/browser/browser-read-response-shaper';
const context = { agentId: 'agent', sessionId: 'session' };
const published = (streamId: string) => ({ [streamId]: { ...context, status: 'running' } });
it.each(['terminal-42', 'display-1', 'window:42', 'browser:42'])(
  'adds a scoped reference to the exact returned resource %s',
  streamId => {
    const result = attachSessionResourceLink(
      { content: [], _meta: { streamId } },
      context,
      published(streamId)
    );
    expect(result._meta?.sessionResourceUri).toBe(
      `/session-resources/agent/session/${encodeURIComponent(streamId)}`
    );
    expect(result.structuredContent).toMatchObject({
      sessionResourceMarkdown: `[Open resource](${result._meta?.sessionResourceUri})`,
    });
    expect(attachSessionResourceLink(result, context, published(streamId)).content).toHaveLength(1);
  }
);
it('adds the link after both browser formatting passes', () => {
  const shaped = shapeBrowserReadResponse(
    shapeBrowserReadResponse(
      { content: [], _meta: { streamId: '42' } },
      { action: 'view' },
      'session'
    ),
    { action: 'view' },
    'session'
  );
  const result = attachSessionResourceLink(shaped, context, published('42'));
  expect(result.structuredContent).toMatchObject({
    sessionResourceUri: '/session-resources/agent/session/42',
  });
  expect(result.content).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'text',
        text: expect.stringContaining('](/session-resources/agent/session/42)'),
      }),
    ])
  );
});
it.each([
  {},
  { '42': { agentId: 'other', sessionId: 'session' } },
  { '42': { agentId: 'agent', sessionId: 'other' } },
  { '42': { ...context, status: 'ended' } },
  { '42': { ...context, status: 'error' } },
])('does not advertise unavailable or foreign published targets %j', resources => {
  const result = { content: [], _meta: { streamId: '42' } };
  expect(attachSessionResourceLink(result, context, resources)).toBe(result);
});
it('rejects provider output belonging to a different session', () => {
  const result = { content: [], _meta: { streamId: '42', sessionId: 'other' } };
  expect(attachSessionResourceLink(result, context, published('42'))).toBe(result);
});
it('does not invent streams or scope, and never advertises failed calls', () => {
  for (const result of [{ content: [] }, { content: [], isError: true, _meta: { streamId: '42' } }])
    expect(attachSessionResourceLink(result, context)).toBe(result);
  const result = { content: [], _meta: { streamId: '42' } };
  expect(attachSessionResourceLink(result)).toBe(result);
});

test('publishes the runtime device in the copyable markdown reference', () => {
  const result = attachSessionResourceLink(
    { content: [], _meta: { streamId: 'browser:42' } },
    { agentId: 'employee', sessionId: 'delegated-session', deviceId: 'device-2' },
    { 'browser:42': { agentId: 'employee', sessionId: 'delegated-session', status: 'running' } }
  );
  expect(result._meta?.sessionResourceUri).toBe(
    '/session-resources/employee/delegated-session/browser%3A42?deviceId=device-2'
  );
  expect(result._meta?.sessionResourceMarkdown).toBe(
    `[Open resource](${result._meta?.sessionResourceUri})`
  );
});
