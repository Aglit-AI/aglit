import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.resolve(__dirname, './CodePreview.tsx'), 'utf8');

describe('CodePreview plain text contrast', () => {
  it('does not auto-highlight terminal text with unreadable token colors', () => {
    expect(source).toContain('isPlainTextLanguage');
    expect(source).toContain('return escapeHtml(safeValue)');
    expect(source).toContain('!text-neutral-900');
  });
});
