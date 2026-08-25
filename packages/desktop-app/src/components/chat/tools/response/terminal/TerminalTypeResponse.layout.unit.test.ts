import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.resolve(__dirname, './TerminalTypeResponse.tsx'), 'utf8');

describe('TerminalTypeResponse mobile preview layout', () => {
  it('renders only normalized string commands', () => {
    expect(source).toContain("typeof args.command === 'string'");
    expect(source).toContain('normalizeTerminalOutput(command).trim()');
    expect(source).not.toContain('args.command as string');
  });

  it('bounds the terminal component inside the mobile timeline', () => {
    expect(source).toContain('h-[128px] min-h-[84px] w-full overflow-hidden');
    expect(source).toContain('<TerminalStreamView');
    expect(source).toContain('variant="compact"');
    expect(source).toContain('autoFocusTerminal={false}');
  });

  it('integrates status and output into one terminal surface', () => {
    expect(source).not.toContain('<ToolPreviewHeader');
    expect(source).not.toContain('<CodePreview');
    expect(source).toContain('title={');
    expect(source).toMatch(/renderOutputPreview\s*\?\s*terminalContent/);
    expect(source).toContain("['eventCount', 'bufferEntries', 'isDelta']");
  });
});
