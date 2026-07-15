import fs from 'node:fs';
import path from 'node:path';

describe('mobile dialog layout', () => {
  it('uses edge-to-edge dialogs in the native mobile embed', () => {
    const source = fs.readFileSync(path.resolve(__dirname, 'Dialog.tsx'), 'utf8');

    expect(source).toContain(
      'const compactFullscreen = isCompact && (fullScreenOnCompact || isMobileWebViewEmbed());'
    );
    expect(source).toContain("'h-[100dvh] max-w-none rounded-none'");
    expect(source).toContain(
      "'px-2 sm:px-4 pt-[calc(env(safe-area-inset-top)+0.5rem)]"
    );
  });
});
