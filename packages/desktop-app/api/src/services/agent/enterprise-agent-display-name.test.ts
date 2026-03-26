import { resolveEnterpriseAgentDisplayName } from './enterprise-agent-display-name';

describe('resolveEnterpriseAgentDisplayName', () => {
  it('returns the friendly enterprise assistant name for canonical ids', () => {
    expect(resolveEnterpriseAgentDisplayName('meridian-lucas')).toBe('Merdy');
    expect(resolveEnterpriseAgentDisplayName('handshake-lucas-agent')).toBe('Handy');
    expect(resolveEnterpriseAgentDisplayName('reddit-lucas-agent')).toBe('Reddy');
  });

  it('returns the friendly name for imported enterprise ids', () => {
    expect(resolveEnterpriseAgentDisplayName('import6ce4fd8b7a_meridian-lucas')).toBe('Merdy');
  });

  it('supports the legacy lucas-prefix meridian alias', () => {
    expect(resolveEnterpriseAgentDisplayName('lucas-meridian-agent')).toBe('Merdy');
  });

  it('returns undefined for non-enterprise ids', () => {
    expect(resolveEnterpriseAgentDisplayName('root-agent')).toBeUndefined();
  });
});
