import { isRetiredGenerationProfile } from './generation-profile-retention';

describe('generation profile retention', () => {
  const candidate = (name: string, modifiedAt = 10, retained = new Set<string>()) =>
    isRetiredGenerationProfile({ name, modifiedAt, cutoff: 20, retainedGenerationIds: retained });
  it.each(['dev-mttno7g7', 'gen-old', 'deploy-20260908-234839-tahoe-base', 'idle-probe-recovery-906dd12b674b443bbe45f7cf2de89d28'])(
    'cleans retired profile %s', name => expect(candidate(name)).toBe(true)
  );
  it('preserves active and draining generations', () => {
    const retained = new Set(['dev-active', 'dev-draining']);
    for (const name of retained) expect(candidate(name, 10, retained)).toBe(false);
  });
  it('reaps retired idle-probe profiles sooner while preserving recent ones', () => {
    const name = 'idle-probe-recovery-906dd12b674b443bbe45f7cf2de89d28';
    const input = { name, cutoff: 20, idleProbeCutoff: 45, retainedGenerationIds: new Set<string>() };
    expect(isRetiredGenerationProfile({ ...input, modifiedAt: 40 })).toBe(true);
    expect(isRetiredGenerationProfile({ ...input, modifiedAt: 50 })).toBe(false);
    expect(isRetiredGenerationProfile({ ...input, modifiedAt: 40, retainedGenerationIds: new Set([name]) })).toBe(false);
  });
  it('preserves new and unrecognized profiles', () => {
    expect(candidate('dev-starting', 21)).toBe(false);
    for (const name of ['Default', 'Chrome', 'dev-', '../dev-old']) {
      expect(candidate(name)).toBe(false);
    }
  });
});
