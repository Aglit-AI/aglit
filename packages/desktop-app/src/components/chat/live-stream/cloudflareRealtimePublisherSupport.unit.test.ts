import { shouldAckVolatileRemoteDesktopInput } from './cloudflareRealtimePublisherSupport';

describe('volatile remote-desktop input ACKs', () => {
  it('does not ACK hover or wheel samples on the shared ordered input channel', () => {
    expect(shouldAckVolatileRemoteDesktopInput('move')).toBe(false);
    expect(shouldAckVolatileRemoteDesktopInput('scroll')).toBe(false);
    expect(shouldAckVolatileRemoteDesktopInput('mouseDrag')).toBe(false);
    expect(shouldAckVolatileRemoteDesktopInput('click')).toBe(true);
  });
});
