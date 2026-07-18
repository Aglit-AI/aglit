import fs from 'node:fs';
import path from 'node:path';

describe('TerminalStreamView compact layout', () => {
  it('does not offset compact terminal thumbnails from the left edge', () => {
    const source = fs.readFileSync(path.resolve(__dirname, './TerminalStreamView.tsx'), 'utf8');

    expect(source).not.toContain('padding-left: 4px');
    expect(source).not.toContain('left: 4px !important');
  });
});