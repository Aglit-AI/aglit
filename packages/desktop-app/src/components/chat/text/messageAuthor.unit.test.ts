import { getMessageAuthor } from './messageAuthor';

describe('message author presentation', () => {
  it('renders the backend speaker independently of the provider message role', () => {
    expect(
      getMessageAuthor({
        metadata: {
          author: {
            kind: 'agent',
            id: 'reviewer',
            displayName: 'Song (Reviewer)',
            role: 'reviewer',
          },
        },
      })
    ).toEqual({ id: 'reviewer', displayName: 'Song (Reviewer)', role: 'reviewer' });
  });

  it('does not infer an author from routing fields or prose', () => {
    expect(getMessageAuthor({ metadata: { agentId: 'reviewer', source: 'reviewer' } })).toBeNull();
    expect(getMessageAuthor({ metadata: { author: { id: 'reviewer' } } })).toBeNull();
  });
});
