import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

import { TimelineToolPreviewProvider } from './TimelineToolPreviewContext';
import { TerminalSnapshotPreview } from './terminal-previews';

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
  const render = (content: string | null, executedCommand?: string) => {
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

  it('renders captured terminal output as a compact snapshot', () => {
    const { host, root } = render('command completed');

    expect(host.textContent).toContain('command completed');
    expect(host.querySelector('[data-testid="terminal-compact-preview-content"]')).not.toBeNull();

    root.unmount();
  });

  it('preserves terminal type and executed command in the standard terminal header', () => {
    const { host, root } = render('command completed', 'pnpm test --runInBand');

    expect(
      host
        .querySelector('[data-testid="terminal-compact-preview-content"]')
        ?.getAttribute('data-terminal-header-title')
    ).toBe('toolPreviews.terminal.snapshot · pnpm test --runInBand');

    root.unmount();
  });
});
