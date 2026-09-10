import fs from 'node:fs';
import path from 'node:path';

describe('TerminalStreamView compact layout', () => {
  it('does not offset compact terminal thumbnails from the left edge', () => {
    const source = fs.readFileSync(path.resolve(__dirname, './TerminalStreamView.tsx'), 'utf8');

    expect(source).not.toContain('padding-left: 4px');
    expect(source).not.toContain('left: 4px !important');
  });

  it('renders compact thumbnails as readable text instead of an xterm canvas', () => {
    const source = fs.readFileSync(path.resolve(__dirname, './TerminalStreamView.tsx'), 'utf8');

    expect(source).toContain('data-testid="terminal-compact-preview-content"');
    expect(source).toContain('{compactPreviewContent}');
    expect(source).toContain('isCompact ? (');
  });

  it('does not wait for an xterm instance in compact previews', () => {
    const source = fs.readFileSync(path.resolve(__dirname, './TerminalStreamView.tsx'), 'utf8');

    expect(source).toContain(
      '!isCompact && !terminal && (!memoizedContent || memoizedContent.trim().length === 0)'
    );
  });

  it('uses consistent traffic-light controls, the stream name, and an expand action', () => {
    const source = fs.readFileSync(path.resolve(__dirname, './TerminalWindowHeader.tsx'), 'utf8');

    expect(source).toContain('bg-[#ff5f56]');
    expect(source).toContain('bg-[#ffbd2e]');
    expect(source).toContain('bg-[#27c93f]');
    expect(source).toContain('aria-label={`Expand ${title}`}');
    expect(source).toContain('{title}');
  });
});
