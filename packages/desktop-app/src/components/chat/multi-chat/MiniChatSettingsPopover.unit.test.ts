import fs from 'node:fs';
import path from 'node:path';

describe('MiniChatSettingsPopover layering', () => {
  it('portals above the mini-chat dock while remaining below modal dialogs', () => {
    const source = fs.readFileSync(path.join(__dirname, 'MiniChatSettingsPopover.tsx'), 'utf8');

    expect(source).toContain('createPortal(');
    expect(source).toContain('z-[2147483646]');
    expect(source).not.toContain('fixed z-[80]');
  });
});
