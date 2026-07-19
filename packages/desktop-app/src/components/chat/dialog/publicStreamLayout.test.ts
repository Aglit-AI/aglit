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

  it('reserves the mobile landscape chat pane and resize gutter', () => {
    expect(
      resolveDesktopStreamPanePercent({
        requestedPercent: 64,
        viewportWidth: 667,
        minStreamPercent: 40,
        maxStreamPercent: 78,
        minChatWidth: 260,
        gutterWidth: 28,
      })
    ).toBeCloseTo(56.8215892);
  });

  it('caps a mobile resize before the chat can cover the stream', () => {
    expect(
      resolveDesktopStreamPanePercent({
        requestedPercent: 78,
        viewportWidth: 844,
        minStreamPercent: 40,
        maxStreamPercent: 78,
        minChatWidth: 260,
        gutterWidth: 28,
      })
    ).toBeCloseTo(65.8767773);
  });
});
