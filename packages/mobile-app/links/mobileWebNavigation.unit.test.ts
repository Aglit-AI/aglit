import { describe, expect, it, jest } from '@jest/globals';

jest.mock('../config/mobileRuntimeConfig', () => ({
  APP_DOMAIN: 'localhost:6173',
  APP_HOST_URL: 'http://localhost:8787',
}));

import { shouldInterceptWebBackNavigation } from './mobileWebNavigation';

describe('shouldInterceptWebBackNavigation', () => {
  it('recognizes the production console root when API traffic uses a different origin', () => {
    expect(shouldInterceptWebBackNavigation('https://console.aglit.ai/')).toBe(true);
  });

  it('does not intercept nested console routes', () => {
    expect(
      shouldInterceptWebBackNavigation('https://console.aglit.ai/devices/device-1/chats')
    ).toBe(false);
  });
});
