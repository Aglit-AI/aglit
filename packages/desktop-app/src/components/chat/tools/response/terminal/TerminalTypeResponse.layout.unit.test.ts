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
  });

  it('uses a black status label while keeping terminal content readable', () => {
    expect(source).toContain('overflow-hidden text-black');
    expect(source).toContain("commandSuccess ? 'text-black' : 'text-rose-700'");
    expect(source).toContain('bg-slate-950 text-slate-100');
    expect(source).toContain('renderOutputPreview && hasOutput');
  });
});
