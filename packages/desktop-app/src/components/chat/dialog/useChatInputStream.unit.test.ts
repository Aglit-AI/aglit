import { resolveInvocationAgentId } from './resolveInvocationAgentId';

describe('resolveInvocationAgentId', () => {
  it('skips empty optimistic conversation agent ids and uses the chat agent', () => {
    expect(
      resolveInvocationAgentId('', '   ', null, undefined, 'aglit-agle-agent', 'root-agent')
    ).toBe('aglit-agle-agent');
  });

  it('returns null when every candidate is empty', () => {
    expect(resolveInvocationAgentId('', ' ', null, undefined)).toBeNull();
  });
});
