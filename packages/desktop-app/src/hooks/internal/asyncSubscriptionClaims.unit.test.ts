import { AsyncSubscriptionClaims } from './asyncSubscriptionClaims';

describe('AsyncSubscriptionClaims', () => {
  it('allows only one caller to own async subscription setup', () => {
    const claims = new AsyncSubscriptionClaims();
    const first = claims.claim('session-1');

    expect(first).not.toBeNull();
    expect(claims.claim('session-1')).toBeNull();
    expect(claims.has('session-1')).toBe(true);
  });

  it('does not let stale async completion release a newer claim', () => {
    const claims = new AsyncSubscriptionClaims();
    const stale = claims.claim('session-1')!;
    claims.cancel('session-1');
    const current = claims.claim('session-1')!;

    claims.release('session-1', stale);
    expect(claims.owns('session-1', current)).toBe(true);

    claims.release('session-1', current);
    expect(claims.has('session-1')).toBe(false);
  });
});
