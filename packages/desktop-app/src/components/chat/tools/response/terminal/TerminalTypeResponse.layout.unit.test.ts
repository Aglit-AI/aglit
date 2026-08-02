import fs from 'node:fs';
import path from 'node:path';

const source = fs.readFileSync(path.resolve(__dirname, './TerminalTypeResponse.tsx'), 'utf8');

describe('TerminalTypeResponse mobile preview layout', () => {
  it('renders only normalized string commands', () => {
    expect(source).toContain("typeof args.command === 'string'");
    expect(source).toContain('normalizeTerminalOutput(command).trim()');
    expect(source).not.toContain('args.command as string');
  });

  it('bounds command and output blocks inside the mobile timeline', () => {
    expect(source).toContain('min-w-0 max-w-full space-y-1 overflow-hidden');
    expect(source).toContain('w-full max-w-full overflow-x-auto');
    expect(source).toContain('w-full max-w-full overflow-auto');
    expect(source).toContain('bg-slate-950 text-slate-100');
    expect(source.match(/forceReadableText/g)).toHaveLength(3);
  });

  it('uses the shared semantic header while keeping terminal content readable', () => {
    expect(source).toContain('overflow-hidden text-foreground');
    expect(source).toContain('<ToolPreviewHeader');
    expect(source).toContain("tone={commandSuccess ? 'success' : 'error'}");
    expect(source).toContain('bg-slate-950 text-slate-100');
    expect(source).toContain('renderOutputPreview && hasOutput');
  });
});
