import { isRemoteDevHostLocation } from './remote-route-paths';

describe('isRemoteDevHostLocation', () => {
  it('treats the canonical https local app host as local dev', () => {
    expect(isRemoteDevHostLocation({ hostname: 'console.aglit.app', port: '' })).toBe(true);
    expect(isRemoteDevHostLocation({ hostname: 'console.aglit.app', port: '443' })).toBe(true);
    expect(isRemoteDevHostLocation({ hostname: 'console.aglit.app', port: '8788' })).toBe(true);
  });

  it('keeps production and non-proxy dev ports off the local remote host', () => {
    expect(isRemoteDevHostLocation({ hostname: 'console.aglit.ai', port: '' })).toBe(false);
    expect(isRemoteDevHostLocation({ hostname: 'console.aglit.app', port: '5174' })).toBe(false);
  });
});
