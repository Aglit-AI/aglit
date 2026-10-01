import fs from 'fs';
import path from 'path';

describe('collapsed stream preview styles', () => {
  const indexCss = fs.readFileSync(path.resolve(__dirname, '../../../index.css'), 'utf8');
  const previewSource = fs.readFileSync(
    path.resolve(__dirname, 'StreamPreviewThumbnailFrame.tsx'),
    'utf8'
  );

  it('uses a neutral dark frame background without a tinted fallback gradient', () => {
    const frameRule = indexCss.match(/\.stream-preview-frame\s*\{([^}]+)\}/)?.[1] ?? '';

    expect(frameRule).toContain('background: rgb(2 6 23 / 0.98)');
    expect(frameRule).not.toContain('linear-gradient');
  });

  it('anchors every stream title label in the bottom-right corner', () => {
    const labels = previewSource.match(/stream-preview-label pointer-events-none[^\"]+/g) ?? [];

    expect(labels).toHaveLength(1);
    for (const label of labels) {
      expect(label).toContain('bottom-1.5 right-1');
      expect(label).not.toContain('left-1 top-1.5');
    }
  });
});
