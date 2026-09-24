import { resolveSessionToolSnapshot } from './managed-session-tools';
const agent = {
  id: 'mike',
  toolIds: ['p1_file', 'p1_passwords'],
  managedSource: { workspaceId: 'team', resourceId: 'mike' },
};
describe('managed session tool adoption', () => {
  it('adopts additions and removes retired tools from its own workspace snapshot', () => {
    expect(
      resolveSessionToolSnapshot(
        agent,
        { workspaceId: 'team', toolIds: ['p1_file', 'retired_tool'] },
        ['p1_system']
      )
    ).toEqual(['p1_file', 'p1_passwords', 'p1_system']);
  });
  it('preserves ordinary pinned session tools', () => {
    expect(
      resolveSessionToolSnapshot({ id: 'mike', toolIds: agent.toolIds }, { toolIds: ['p1_file'] }, [
        'p1_system',
      ])
    ).toEqual(['p1_file']);
  });
  it('does not adopt a different workspace or agent resource', () => {
    expect(
      resolveSessionToolSnapshot(agent, { workspaceId: 'other', toolIds: ['p1_file'] }, [])
    ).toEqual(['p1_file']);
    expect(
      resolveSessionToolSnapshot(
        { ...agent, managedSource: { workspaceId: 'team', resourceId: 'other' } },
        { workspaceId: 'team', toolIds: ['p1_file'] },
        []
      )
    ).toEqual(['p1_file']);
  });
  it('initializes a new snapshot and deduplicates always-enabled tools', () => {
    expect(resolveSessionToolSnapshot(agent, {}, ['p1_file', 'p1_system'])).toEqual([
      'p1_file',
      'p1_passwords',
      'p1_system',
    ]);
  });
});
