import fs from 'node:fs';
import path from 'node:path';

describe('mobile dialog layout', () => {
  it('uses a safe-area-aware bottom sheet by default on narrow screens', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'Dialog.tsx'), 'utf8');

    expect(source).toContain('const mobileSheet = !compactFullscreen');
    expect(source).toContain("'max-w-none rounded-b-none rounded-t-[28px] border-b-0'");
    expect(source).toContain('data-dialog-layout={');
    expect(source).toContain("'mobile-sheet'");
    expect(source).toContain('pt-[calc(env(safe-area-inset-top)+0.75rem)]');
    expect(source).toContain("paddingBottom: mobileSheet ? 'env(safe-area-inset-bottom)'");
  });

  it('keeps explicit compact full-screen dialogs and tracks the visual viewport', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'Dialog.tsx'), 'utf8');

    expect(source).toContain('const compactFullscreen = isCompact && fullScreenOnCompact;');
    expect(source).toContain("'h-full max-w-none rounded-none'");
    expect(source).toContain('pt-[env(safe-area-inset-top)]');
    expect(source).toContain('pb-[env(safe-area-inset-bottom)]');
    expect(source).toContain('window.visualViewport?.addEventListener');
    expect(source).toContain('visualViewport?.height ?? window.innerHeight');
  });
});
