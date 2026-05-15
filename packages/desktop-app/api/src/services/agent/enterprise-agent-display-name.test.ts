import { resolveEnterpriseAgentDisplayName } from './enterprise-agent-display-name';

describe('resolveEnterpriseAgentDisplayName', () => {
  it('returns restored primary worker names for canonical enterprise assistant ids', () => {
    expect(resolveEnterpriseAgentDisplayName('meridian-lucas')).toBe('Merdy');
    expect(resolveEnterpriseAgentDisplayName('handshake-lucas-agent')).toBe('Handy');
    expect(resolveEnterpriseAgentDisplayName('reddit-lucas-agent')).toBe('Reddy');
    expect(resolveEnterpriseAgentDisplayName('xai-lucas-agent')).toBe('Xari');
  });

  it('returns restored primary worker names for imported enterprise ids', () => {
    expect(resolveEnterpriseAgentDisplayName('import6ce4fd8b7a_meridian-lucas')).toBe('Merdy');
  });

  it('supports the legacy lucas-prefix enterprise alias', () => {
    expect(resolveEnterpriseAgentDisplayName('lucas-meridian-agent')).toBe('Merdy');
  });

  it('returns undefined for non-enterprise ids', () => {
    expect(resolveEnterpriseAgentDisplayName('root-agent')).toBeUndefined();
  });
});
