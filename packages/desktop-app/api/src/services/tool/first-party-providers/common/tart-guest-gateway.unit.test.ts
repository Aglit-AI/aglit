import { isTartVmnetGateway, rewriteTartGuestBridgeUrl } from './tart-guest-gateway';

describe('tart guest gateway rewrite', () => {
  it('rewrites a stale Tart vmnet bridge onto the live guest default-route gateway', () => {
    expect(rewriteTartGuestBridgeUrl('http://192.168.2.1:51873', '192.168.64.1')).toBe(
      'http://192.168.64.1:51873'
    );
    expect(rewriteTartGuestBridgeUrl('http://192.168.64.1:51873/', '192.168.2.1')).toBe(
      'http://192.168.2.1:51873'
    );
  });

  it('leaves a matching Tart gateway and non-Tart hosts unchanged', () => {
    expect(rewriteTartGuestBridgeUrl('http://192.168.64.1:51873', '192.168.64.1')).toBe(
      'http://192.168.64.1:51873'
    );
    expect(rewriteTartGuestBridgeUrl('http://10.0.0.8:51873', '192.168.64.1')).toBe(
      'http://10.0.0.8:51873'
    );
    expect(rewriteTartGuestBridgeUrl('http://192.168.2.1:51873', null)).toBe(
      'http://192.168.2.1:51873'
    );
    expect(rewriteTartGuestBridgeUrl('http://192.168.2.1:51873', '192.168.1.1')).toBe(
      'http://192.168.2.1:51873'
    );
  });

  it('recognizes the documented Tart host-only gateways', () => {
    expect(isTartVmnetGateway('192.168.64.1')).toBe(true);
    expect(isTartVmnetGateway('192.168.2.1')).toBe(true);
    expect(isTartVmnetGateway('192.168.64.9')).toBe(false);
    expect(isTartVmnetGateway('127.0.0.1')).toBe(false);
  });
});
