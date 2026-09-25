import { describe, expect, it } from '@jest/globals';

import { resolveAppHostUnknownRouteRecoveryPath } from './utils/appRouteRecovery';

describe('web app route recovery', () => {
  it('recovers unsupported app-host paths to root', () => {
    expect(resolveAppHostUnknownRouteRecoveryPath('console.aglit.ai', '/legacy-dead-link')).toBe(
      '/'
    );
    expect(resolveAppHostUnknownRouteRecoveryPath('localhost', '/legacy-dead-link')).toBe('/');
  });

  it('does not rewrite root or marketing-host paths', () => {
    expect(resolveAppHostUnknownRouteRecoveryPath('console.aglit.ai', '/')).toBeNull();
    expect(resolveAppHostUnknownRouteRecoveryPath('aglit.ai', '/legacy-dead-link')).toBeNull();
  });
});
