import {
  isSlugDerivedAgentDisplayName,
  resolveEnterpriseAgentDisplayName,
} from './enterprise-agent-display-name';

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

  it('maps managed device agent ids to the device display name', () => {
    expect(resolveEnterpriseAgentDisplayName('aglit-agle-agent')).toBe('Agle');
    expect(resolveEnterpriseAgentDisplayName('aglit-iris-agent')).toBe('Iris');
  });

  it('treats title-cased managed device ids as slug-derived names', () => {
    expect(isSlugDerivedAgentDisplayName('aglit-agle-agent', 'Aglit Agle Agent')).toBe(true);
    expect(isSlugDerivedAgentDisplayName('aglit-agle-agent', 'Agle')).toBe(false);
  });
});
