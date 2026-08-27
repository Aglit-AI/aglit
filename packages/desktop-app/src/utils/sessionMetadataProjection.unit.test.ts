import { projectCanonicalSessionMetadata } from './sessionMetadataProjection';

describe('projectCanonicalSessionMetadata', () => {
  it('uses the canonical explicit session title and identity', () => {
    expect(
      projectCanonicalSessionMetadata({
        sessionId: ' session-1 ',
        title: ' Durable title ',
        sessionContext: { titleSource: 'explicit' } as any,
        fallbackTitle: 'Stale dock title',
        agentId: ' employee-1 ',
        agentName: ' Myra ',
      })
    ).toEqual({
      sessionId: 'session-1',
      title: 'Durable title',
      hasExplicitTitle: true,
      agentId: 'employee-1',
      agentName: 'Myra',
    });
  });

  it('falls back through the same projection for recent and mini chat surfaces', () => {
    expect(
      projectCanonicalSessionMetadata({
        sessionId: 'session-2',
        title: 'New chat',
        fallbackTitle: 'Canonical fallback',
      }).title
    ).toBe('Canonical fallback');
  });
});
