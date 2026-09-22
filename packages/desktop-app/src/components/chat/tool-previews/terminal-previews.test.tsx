import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { TimelineToolPreviewProvider } from './TimelineToolPreviewContext';
import {
  TerminalActionTimelinePreview,
  TerminalSessionListPreview,
  TerminalSnapshotPreview,
} from './terminal-previews';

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

describe('TerminalSnapshotPreview', () => {
  const render = (content: string | null, executedCommand?: string, emptyWhenNoContent = false) => {
    const host = document.createElement('div');
    const root = createRoot(host);
    flushSync(() => {
      root.render(
        <TimelineToolPreviewProvider>
          <TerminalSnapshotPreview
            content={content}
            executedCommand={executedCommand}
            streamId="settled-terminal"
            terminalSessionId="settled-terminal"
            resolveStreamById={() => null}
            emptyWhenNoContent={emptyWhenNoContent}
          />
        </TimelineToolPreviewProvider>
      );
    });
    return { host, root };
  };

  it('does not render an indefinite live placeholder for a settled timeline terminal without output', () => {
    const { host, root } = render(null);

    expect(host.textContent).toBe('');
    expect(host.querySelector('.animate-spin')).toBeNull();

    root.unmount();
  });

  it('renders terminal creation as a single compact prompt', () => {
    const { host, root } = render(null, undefined, true);

    expect(host.textContent).toBe('$');
    expect(host.querySelector('[aria-label="toolPreviews.terminal.snapshot"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="terminal-compact-preview-content"]')).toBeNull();

    root.unmount();
  });

  it('renders captured terminal output as a compact snapshot', () => {
    const { host, root } = render('command completed');

    expect(host.textContent).toContain('command completed');
    expect(host.querySelector('pre')).not.toBeNull();
    expect(host.querySelector('[data-testid="terminal-compact-preview-content"]')).toBeNull();

    root.unmount();
  });

  it('renders timeline commands and output without mounting a mini terminal', () => {
    const { host, root } = render('command completed', 'pnpm test --runInBand');

    expect(host.textContent).toContain('$ pnpm test --runInBand');
    expect(host.textContent).toContain('command completed');
    expect(host.querySelector('[data-testid="terminal-compact-preview-content"]')).toBeNull();

    root.unmount();
  });
});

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
        />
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
        />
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
        />
      );
    });

    expect(host.textContent).toContain('$ ls /missing');
    expect(host.textContent).toContain('No such file or directory');
    expect(host.querySelector('.border-rose-500\\/45')).not.toBeNull();
    expect(host.querySelector('.bg-neutral-950')).not.toBeNull();
    root.unmount();
  });

  it('removes an echoed command from output so the prompt only appears once', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    flushSync(() => {
      root.render(
        <TerminalActionTimelinePreview
          action="type"
          command="pnpm test"
          output={'$ pnpm test\n17 tests passed'}
          isResponse
        />
      );
    });

    expect(host.textContent).toContain('$ pnpm test');
    expect(host.textContent).toContain('17 tests passed');
    expect(host.textContent?.match(/\$/g)).toHaveLength(1);
    root.unmount();
  });

  it('does not invent transcript content when structured output is empty', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    flushSync(() => {
      root.render(
        <TerminalActionTimelinePreview
          action="view"
          status="idle"
          terminalLabel="Build terminal"
          isResponse
        />
      );
    });

    expect(host.textContent).not.toContain('View terminal output');
    expect(host.textContent).not.toContain('Build terminal');
    expect(host.textContent).not.toContain('Complete');
    expect(host.textContent).not.toContain('terminal-1');
    expect(host.textContent).not.toContain('idle');
    expect(host.querySelector('.bg-neutral-950')).toBeNull();
    root.unmount();
  });

  it('renders structured terminal output directly', () => {
    const host = document.createElement('div');
    const root = createRoot(host);
    flushSync(() => {
      root.render(
        <TerminalActionTimelinePreview action="view" output="promotion completed" isResponse />
      );
    });

    expect(host.textContent).toContain('promotion completed');
    root.unmount();
  });
});
