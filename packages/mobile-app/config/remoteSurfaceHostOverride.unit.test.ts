import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveRemoteSurfaceHostOverride } from './remoteSurfaceHostOverride';

describe('resolveRemoteSurfaceHostOverride', () => {
  it('uses statically readable iOS and shared Expo overrides before the dynamic fallback', () => {
    assert.equal(
      resolveRemoteSurfaceHostOverride({
        platform: 'ios',
        ios: ' https://app.aglit.dev/ ',
        shared: 'https://app.aglit.ai/',
        fallback: 'https://fallback.invalid/',
      }),
      'https://app.aglit.dev/'
    );
    assert.equal(
      resolveRemoteSurfaceHostOverride({
        platform: 'ios',
        shared: ' https://app.aglit.dev/ ',
        fallback: 'https://fallback.invalid/',
      }),
      'https://app.aglit.dev/'
    );
  });

  it('does not use the other platform override', () => {
    assert.equal(
      resolveRemoteSurfaceHostOverride({
        platform: 'ios',
        android: 'https://android.invalid/',
        fallback: 'https://fallback.invalid/',
      }),
      'https://fallback.invalid/'
    );
  });
});
