import { resolveDesktopStreamPanePercent } from './publicStreamLayout';

describe('resolveDesktopStreamPanePercent', () => {
  it('reserves the minimum chat column before assigning desktop stream width', () => {
    expect(
      resolveDesktopStreamPanePercent({
        requestedPercent: 72,
        viewportWidth: 1280,
        minStreamPercent: 48,
        maxStreamPercent: 70,
        minChatWidth: 430,
        gutterWidth: 28,
      })
    ).toBeCloseTo(64.21875);
  });

  it('uses the requested stream width when the chat column has enough room', () => {
    expect(
      resolveDesktopStreamPanePercent({
        requestedPercent: 60,
        viewportWidth: 1600,
        minStreamPercent: 48,
        maxStreamPercent: 70,
        minChatWidth: 430,
        gutterWidth: 28,
      })
    ).toBe(60);
  });

  it('keeps the stream usable on very narrow split-capable widths', () => {
    expect(
      resolveDesktopStreamPanePercent({
        requestedPercent: 72,
        viewportWidth: 800,
        minStreamPercent: 48,
        maxStreamPercent: 70,
        minChatWidth: 430,
        gutterWidth: 28,
      })
    ).toBe(48);
  });
});
