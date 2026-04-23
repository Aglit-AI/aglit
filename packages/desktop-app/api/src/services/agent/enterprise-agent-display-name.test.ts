import { resolveEnterpriseAgentDisplayName } from './enterprise-agent-display-name';

describe('resolveEnterpriseAgentDisplayName', () => {
  it('returns Lucas for canonical enterprise assistant ids', () => {
    expect(resolveEnterpriseAgentDisplayName('meridian-lucas')).toBe('Lucas');
    expect(resolveEnterpriseAgentDisplayName('handshake-lucas-agent')).toBe('Lucas');
    expect(resolveEnterpriseAgentDisplayName('reddit-lucas-agent')).toBe('Lucas');
    expect(resolveEnterpriseAgentDisplayName('xai-lucas-agent')).toBe('Lucas');
  });

  it('returns Lucas for imported enterprise ids', () => {
    expect(resolveEnterpriseAgentDisplayName('import6ce4fd8b7a_meridian-lucas')).toBe('Lucas');
  });

  it('supports the legacy lucas-prefix enterprise alias', () => {
    expect(resolveEnterpriseAgentDisplayName('lucas-meridian-agent')).toBe('Lucas');
  });

  it('returns undefined for non-enterprise ids', () => {
    expect(resolveEnterpriseAgentDisplayName('root-agent')).toBeUndefined();
  });
});
