import { resolveRemoteEmployeeDocumentTitle } from './remoteEmployeeDocumentTitle';

const primary = {
  primaryAssistantAgentId: 'mike',
  primaryAssistantName: 'Mike',
  primaryAssistantShortDescription: 'Manager',
};

describe('remote employee document identity', () => {
  it('uses the resolved employee profile', () => {
    expect(
      resolveRemoteEmployeeDocumentTitle({
        ...primary,
        resolvedAgentId: 'agle',
        resolvedAgentName: 'Agle',
        resolvedAgentShortDescription: 'Engineer',
      })
    ).toBe('Agle | Engineer');
  });
  it('does not borrow primary metadata for another employee or unresolved scope', () => {
    expect(resolveRemoteEmployeeDocumentTitle({ ...primary, resolvedAgentId: 'agle' })).toBe(
      'Aglit AI'
    );
    expect(resolveRemoteEmployeeDocumentTitle(primary)).toBe('Aglit AI');
    expect(
      resolveRemoteEmployeeDocumentTitle({
        ...primary,
        resolvedAgentId: 'agle',
        resolvedAgentName: 'Agle',
      })
    ).toBe('Agle');
  });
  it('uses primary metadata only for the explicitly resolved primary identity', () => {
    expect(resolveRemoteEmployeeDocumentTitle({ ...primary, resolvedAgentId: 'mike' })).toBe(
      'Mike | Manager'
    );
  });
});
