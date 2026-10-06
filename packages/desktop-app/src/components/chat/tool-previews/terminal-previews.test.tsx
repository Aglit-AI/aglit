import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { TerminalActionTimelinePreview, TerminalSessionListPreview } from './terminal-previews';

jest.mock('@/i18n', () => ({
  useTypedTranslation: () => ({ t: (key: string) => key }),
}));

jest.mock('../live-stream/ToolLiveStreamPreview', () => ({
  ToolLiveStreamPreview: ({
    terminalContent,
    terminalHeaderTitle,
  }: {
    terminalContent?: string | null;
    terminalHeaderTitle?: string | null;
  }) => (
    <div
      data-testid="terminal-compact-preview-content"
      data-terminal-header-title={terminalHeaderTitle}
    >
      {terminalContent}
    </div>
  ),
}));

jest.mock('../live-stream/TerminalStreamView', () => ({
  TerminalStreamView: ({ content }: { content: string }) => (
    <div data-testid="terminal-compact-preview-content">{content}</div>
  ),
}));

describe('TerminalSessionListPreview', () => {
  it('renders terminal streams as horizontally scrollable native cards without terminal chrome', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    flushSync(() => {
      root.render(
        <TerminalSessionListPreview
          sessions={[
            { id: 'terminal-1', name: 'Build watcher' },
            { id: 'terminal-2', name: 'Test runner' },
          ]}
        />,
      );
    });

    expect(host.textContent).toContain('Build watcher');
    expect(host.textContent).toContain('Test runner');
    expect(host.querySelector('.overflow-x-auto')).not.toBeNull();
    expect(host.querySelectorAll('.snap-start')).toHaveLength(2);
    expect(host.querySelector('[data-testid="terminal-compact-preview-content"]')).toBeNull();
    root.unmount();
  });
});

describe('TerminalActionTimelinePreview', () => {
  it('labels the previous read when no new output arrives, then removes the label for fresh output', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    flushSync(() =>
      root.render(
        <TerminalActionTimelinePreview
          action="view"
          output="Build started"
          outputUnchanged
          isResponse
        />,
      ),
    );
    expect(host.textContent).toContain('No new output · Showing previous read');
    expect(host.querySelector('pre')?.textContent).toBe('Build started');
    expect(host.querySelector('[data-terminal-empty-state]')).toBeNull();
    flushSync(() =>
      root.render(
        <TerminalActionTimelinePreview action="view" output="Build finished" isResponse />,
      ),
    );
    expect(host.textContent).not.toContain('Showing previous read');
    expect(host.querySelector('pre')?.textContent).toBe('Build finished');
    root.unmount();
  });

  it('uses a compact terminal surface without mounting a terminal or frame renderer', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    flushSync(() => {
      root.render(
        <TerminalActionTimelinePreview
          action="type"
          command="pnpm test"
          output="17 tests passed"
          isResponse
        />,
      );
    });

    expect(host.textContent).toContain('$ pnpm test');
    expect(host.textContent).toContain('17 tests passed');
    expect(host.querySelector('[data-testid="terminal-compact-preview-content"]')).toBeNull();
    expect(host.querySelector('.bg-neutral-950')).not.toBeNull();
    root.unmount();
  });

  it('uses error terminal chrome for a failed command while preserving its output', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    flushSync(() => {
      root.render(
        <TerminalActionTimelinePreview
          action="type"
          command="ls /missing"
          output="ls: /missing: No such file or directory"
          isError
          isResponse
        />,
      );
    });

    expect(host.textContent).toContain('$ ls /missing');
    expect(host.textContent).toContain('No such file or directory');
    expect(host.querySelector('.border-rose-500\\/45')).not.toBeNull();
    expect(host.querySelector('.bg-neutral-950')).not.toBeNull();
    root.unmount();
  });

  it.each(['$', '>'])('removes a %s echoed command while preserving later prompts', (prompt) => {
    const host = document.createElement('div');
    const root = createRoot(host);
    flushSync(() => {
      root.render(
        <TerminalActionTimelinePreview
          action="type"
          command="pnpm test"
          output={`${prompt} pnpm test\n17 tests passed\n> next command`}
          isResponse
        />,
      );
    });

    expect(host.textContent).toContain('$ pnpm test');
    expect(host.textContent).toContain('17 tests passed');
    expect(host.textContent?.match(/\$/g)).toHaveLength(1);
    expect(host.textContent).toContain('> next command');
    expect(host.textContent).not.toContain('> pnpm test');
    root.unmount();
  });

  it('shows an explicit empty state without inventing transcript content', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    flushSync(() => {
      root.render(
        <TerminalActionTimelinePreview
          action="view"
          status="idle"
          terminalLabel="Build terminal"
          isResponse
        />,
      );
    });

    expect(host.textContent).not.toContain('View terminal output');
    expect(host.textContent).not.toContain('Build terminal');
    expect(host.textContent).not.toContain('Complete');
    expect(host.textContent).not.toContain('terminal-1');
    expect(host.textContent).not.toContain('idle');
    expect(host.querySelector('.bg-neutral-950')).not.toBeNull();
    expect(host.textContent).toContain('No terminal output was captured for this action.');
    root.unmount();
  });

  it('renders structured terminal output directly', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    flushSync(() => {
      root.render(
        <TerminalActionTimelinePreview action="view" output="promotion completed" isResponse />,
      );
    });

    expect(host.textContent).toContain('promotion completed');
    root.unmount();
  });
});
