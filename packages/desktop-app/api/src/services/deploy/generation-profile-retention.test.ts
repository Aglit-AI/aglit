import { isRetiredGenerationProfile } from './generation-profile-retention';

describe('generation profile retention', () => {
  const candidate = (name: string, modifiedAt = 10, retained = new Set<string>()) =>
    isRetiredGenerationProfile({ name, modifiedAt, cutoff: 20, retainedGenerationIds: retained });
  it.each(['dev-mttno7g7', 'gen-old', 'deploy-20260908-234839-tahoe-base'])(
    'cleans retired profile %s', name => expect(candidate(name)).toBe(true)
  );
  it('preserves active and draining generations', () => {
    const retained = new Set(['dev-active', 'dev-draining']);
    for (const name of retained) expect(candidate(name, 10, retained)).toBe(false);
  });
  it('preserves new and unrecognized profiles', () => {
    expect(candidate('dev-starting', 21)).toBe(false);
    for (const name of ['Default', 'Chrome', 'dev-', '../dev-old']) {
      expect(candidate(name)).toBe(false);
    }
  });
});
