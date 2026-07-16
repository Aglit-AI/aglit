import fs from 'fs';

describe('mobile safe-area stream actions', () => {
  it('uses a fixed monochrome rail in the left native safe-area strip', () => {
    const source = fs.readFileSync(require.resolve('./MobileDraggableActionRail'), 'utf8');

    expect(source).toContain('data-aglit-fixed-safe-area-action-rail');
    expect(source).toContain('data-aglit-fixed-inline-action-rail');
    expect(source).toContain('--aglit-native-safe-area-left');
    expect(source).toContain('fixed bottom-0 left-0 top-0');
    expect(source).toContain('bg-black');
    expect(source).not.toContain('localStorage');
    expect(source).not.toContain('onPointerMove');
  });
});
