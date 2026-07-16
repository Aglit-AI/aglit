import { applyMobileDesktopStreamOrientation } from './mobileDesktopStreamOrientation';

describe('mobile desktop stream orientation', () => {
  it('locks landscape while fullscreen', async () => {
    const lockLandscape = jest.fn().mockResolvedValue(true);
    const lockPortrait = jest.fn().mockResolvedValue(true);

    await applyMobileDesktopStreamOrientation({ lockLandscape, lockPortrait }, true);

    expect(lockLandscape).toHaveBeenCalledTimes(1);
    expect(lockPortrait).not.toHaveBeenCalled();
  });

  it('restores portrait when fullscreen closes', async () => {
    const lockPortrait = jest.fn().mockResolvedValue(true);
    const unlockAll = jest.fn().mockResolvedValue(true);

    await applyMobileDesktopStreamOrientation({ lockPortrait, unlockAll }, false);

    expect(lockPortrait).toHaveBeenCalledTimes(1);
    expect(unlockAll).not.toHaveBeenCalled();
  });

  it('falls back to unlocking orientation on older native builds', async () => {
    const unlockAll = jest.fn().mockResolvedValue(true);

    await applyMobileDesktopStreamOrientation({ unlockAll }, false);

    expect(unlockAll).toHaveBeenCalledTimes(1);
  });
});
