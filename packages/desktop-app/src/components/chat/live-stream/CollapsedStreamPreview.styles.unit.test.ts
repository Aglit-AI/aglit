import fs from 'fs';
import path from 'path';

describe('collapsed stream preview styles', () => {
  const indexCss = fs.readFileSync(path.resolve(__dirname, '../../../index.css'), 'utf8');

  it('uses a neutral dark frame background without a tinted fallback gradient', () => {
    const frameRule = indexCss.match(/\.stream-preview-frame\s*\{([^}]+)\}/)?.[1] ?? '';

    expect(frameRule).toContain('background: rgb(2 6 23 / 0.98)');
    expect(frameRule).not.toContain('linear-gradient');
  });
});
