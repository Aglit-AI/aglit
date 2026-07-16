import fs from 'node:fs';
import path from 'node:path';

const dialogSource = fs.readFileSync(path.resolve(__dirname, './Dialog.tsx'), 'utf8');

describe('Dialog title styling', () => {
  it('renders titles and descriptions without the dark liquid-glass text glow', () => {
    expect(dialogSource).not.toContain('liquidGlassTextClassName');
    expect(dialogSource).not.toMatch(/<h2[^>]+aglit-liquid-glass-text/);
    expect(dialogSource).not.toMatch(/<p[^>]+aglit-liquid-glass-text/);
  });
});
