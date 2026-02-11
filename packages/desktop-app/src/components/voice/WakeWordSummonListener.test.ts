import { resolveWakeWordWindowContext } from './wakeWordWindowContext';

describe('resolveWakeWordWindowContext', () => {
  it('treats role=main as desktop even when electronAPI is not ready yet', () => {
    const context = resolveWakeWordWindowContext({
      __AGLIT_WINDOW_ROLE__: 'main',
    } as any);

    expect(context.isDesktop).toBe(true);
    expect(context.isOverlayWindow).toBe(false);
    expect(context.role).toBe('main');
  });

  it('treats role=session-overlay as overlay window', () => {
    const context = resolveWakeWordWindowContext({
      __AGLIT_WINDOW_ROLE__: 'session-overlay',
      electronAPI: {},
    } as any);

    expect(context.isDesktop).toBe(false);
    expect(context.isOverlayWindow).toBe(true);
    expect(context.role).toBe('session-overlay');
  });

  it('falls back to electronAPI detection when no explicit role is set', () => {
    const context = resolveWakeWordWindowContext({
      electronAPI: {},
    } as any);

    expect(context.isDesktop).toBe(true);
    expect(context.isOverlayWindow).toBe(false);
    expect(context.role).toBeUndefined();
  });
});
