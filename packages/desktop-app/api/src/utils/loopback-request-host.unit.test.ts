import { isLoopbackRequestHost } from './loopback-request-host';

describe('isLoopbackRequestHost', () => {
  it('accepts direct loopback hosts', () => {
    expect(isLoopbackRequestHost({ host: '127.0.0.1:49282' })).toBe(true);
    expect(isLoopbackRequestHost({ host: 'localhost:49282' })).toBe(true);
    expect(isLoopbackRequestHost({ host: '[::1]:49282' })).toBe(true);
  });

  it('uses the client-visible forwarded host ahead of a rewritten loopback Host', () => {
    expect(
      isLoopbackRequestHost({
        host: '127.0.0.1:49282',
        'x-forwarded-host': '6274c588cc041450-api.aglit.ai',
      })
    ).toBe(false);
  });

  it('accepts a forwarded loopback host for local reverse proxies', () => {
    expect(
      isLoopbackRequestHost({
        host: 'internal-proxy',
        'x-forwarded-host': 'app.localhost:8788',
      })
    ).toBe(true);
  });
});
