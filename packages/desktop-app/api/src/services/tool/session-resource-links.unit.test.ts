import { attachSessionResourceLink } from './session-resource-links';
import { shapeBrowserReadResponse } from './first-party-providers/browser/browser-read-response-shaper';
const context = { agentId: 'agent', sessionId: 'session' };
it.each(['terminal-42', 'display-1', 'window:42', 'browser:42'])(
  'adds a scoped reference to the exact returned resource %s',
  streamId => {
    const result = attachSessionResourceLink({ content: [], _meta: { streamId } }, context);
    expect(result._meta?.sessionResourceUri).toBe(
      `/session-resources/agent/session/${encodeURIComponent(streamId)}`
    );
    expect(attachSessionResourceLink(result, context).content).toHaveLength(1);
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
  const result = attachSessionResourceLink(shaped, context);
  expect(result.structuredContent?.sessionResourceUri).toBe('/session-resources/agent/session/42');
  expect(result.content).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        type: 'text',
        text: expect.stringContaining('](/session-resources/agent/session/42)'),
      }),
    ])
  );
});
it('does not invent streams or scope, and never advertises failed calls', () => {
  for (const result of [{ content: [] }, { content: [], isError: true, _meta: { streamId: '42' } }])
    expect(attachSessionResourceLink(result, context)).toBe(result);
  const result = { content: [], _meta: { streamId: '42' } };
  expect(attachSessionResourceLink(result)).toBe(result);
});
