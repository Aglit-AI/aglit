import { matchesConfiguredLocalAppHostname } from './utils/localAppHostname';

describe('matchesConfiguredLocalAppHostname', () => {
  it('matches an explicitly configured USB IPv6 hostname with or without brackets', () => {
    expect(matchesConfiguredLocalAppHostname('[fd81:ab67:d21b::2]', '[fd81:ab67:d21b::2]')).toBe(
      true
    );
    expect(matchesConfiguredLocalAppHostname('fd81:ab67:d21b::2', '[fd81:ab67:d21b::2]')).toBe(
      true
    );
  });

  it('does not classify hosts as local when no hostname is configured', () => {
    expect(matchesConfiguredLocalAppHostname('console.aglit.ai', '')).toBe(false);
  });

  it('does not match a different hostname', () => {
    expect(matchesConfiguredLocalAppHostname('evil.example', '[fd81:ab67:d21b::2]')).toBe(false);
  });
});
