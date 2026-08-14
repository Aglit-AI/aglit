import fs from 'fs';

describe('mobile safe-area stream actions', () => {
  it('uses a bottom dock in portrait and a cutout-aware side rail in landscape', () => {
    const source = fs.readFileSync(require.resolve('./MobileDraggableActionRail'), 'utf8');
    const mobileShellSource = fs.readFileSync(
      require.resolve('../../../../../mobile-app/components/pages/MobileAuthenticatedWebViewPage'),
      'utf8'
    );

    expect(source).toContain('data-aglit-fixed-safe-area-action-rail');
    expect(source).toContain('data-aglit-fixed-inline-action-rail');
    expect(source).toContain('data-aglit-portrait-action-rail');
    expect(source).toContain('fixed bottom-0 left-0 right-0');
    expect(source).toContain('data-aglit-landscape-action-rail');
    expect(source).toContain('fixed bottom-0 top-0');
    expect(mobileShellSource).toContain("safeLeft > safeRight ? 'left'");
    expect(mobileShellSource).toContain("data-aglit-native-cutout-side='right'");
    expect(mobileShellSource).toContain('left: 0 !important;');
    expect(mobileShellSource).toContain('right: auto !important;');
    expect(source).toContain('bg-black');
    const playerSource = fs.readFileSync(require.resolve('./WebRTCLiveStreamPlayer'), 'utf8');
    expect(playerSource).toContain("background: '#000000'");
    expect(playerSource).not.toContain("background: 'rgba(0, 0, 0, 0.94)'");
    expect(playerSource).toContain("token !== 'bg-transparent'");
    expect(playerSource).toContain("token !== 'stream-window-shell-borderless'");
    expect(playerSource).toContain("isFullscreenLike ? 'bg-black' : ''");
    expect(source).not.toContain('localStorage');
    expect(source).not.toContain('onPointerMove');
  });
});
