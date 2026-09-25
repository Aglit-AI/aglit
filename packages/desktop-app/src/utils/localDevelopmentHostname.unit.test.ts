import { isLocalDevelopmentHostname } from './localDevelopmentHostname';

describe('isLocalDevelopmentHostname', () => {
  it('accepts a USB private IPv6 host only for development builds', () => {
    expect(isLocalDevelopmentHostname('[fd81:ab67:d21b::2]', true)).toBe(true);
    expect(isLocalDevelopmentHostname('[fd81:ab67:d21b::2]', false)).toBe(false);
  });

  it('always accepts loopback and localhost aliases', () => {
    expect(isLocalDevelopmentHostname('localhost', false)).toBe(true);
    expect(isLocalDevelopmentHostname('app.localhost', false)).toBe(true);
    expect(isLocalDevelopmentHostname('console.aglit.test', false)).toBe(true);
    expect(isLocalDevelopmentHostname('anthropic.aglit.test', false)).toBe(true);
  });

  it('does not accept public or production hosts', () => {
    expect(isLocalDevelopmentHostname('console.aglit.ai', true)).toBe(false);
    expect(isLocalDevelopmentHostname('evil.example', true)).toBe(false);
  });
});
