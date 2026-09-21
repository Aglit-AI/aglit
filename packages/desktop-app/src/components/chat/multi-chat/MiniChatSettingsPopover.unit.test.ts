import fs from 'node:fs';
import path from 'node:path';

describe('MiniChatSettingsPopover layering', () => {
  it('portals above the mini-chat dock while remaining below modal dialogs', () => {
    const source = fs.readFileSync(path.join(__dirname, 'MiniChatSettingsPopover.tsx'), 'utf8');

    expect(source).toContain('createPortal(');
    expect(source).toContain('z-[2147483646]');
    expect(source).not.toContain('fixed z-[80]');
  });

  it('opens the shared agent settings dialog from the windowed chat gear', () => {
    const source = fs.readFileSync(path.join(__dirname, 'MiniChatSettingsPopover.tsx'), 'utf8');

    expect(source).toContain('Agent settings');
    expect(source).toContain('System prompt, approvals, passwords, equipment, access');
    expect(source).toContain('<AgentMemoryDialog');
    expect(source).toContain('agentId={chat.agentId}');
  });
});
