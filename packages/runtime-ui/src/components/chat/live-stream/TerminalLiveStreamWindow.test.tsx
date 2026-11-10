import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TerminalLiveStreamWindow } from './TerminalLiveStreamWindow';

const mockSendInput = jest.fn();
jest.mock('@/i18n', () => ({ useTypedTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@aglit-ai/types', () => ({ deriveStreamTitle: () => 'Terminal' }));
jest.mock('../../../stores/remoteScopeStore', () => ({ useRemoteScopeStore: () => true }));
jest.mock('./LiveStreamWindowHeader', () => ({ LiveStreamWindowHeader: () => null }));
jest.mock('./LiveStreamWindowFooter', () => ({ LiveStreamWindowFooter: () => null, PREVIEW_FOOTER_HEIGHT: 20 }));
jest.mock('./useTerminalStream', () => ({ useTerminalStream: () => ({ content: '', status: 'running', sendInput: mockSendInput }) }));
jest.mock('./terminalLiveStreamUtils', () => ({
  getTerminalFrames: () => [], getLatestAnnotation: () => null,
  getLatestPreviewLine: () => '', formatFooterText: () => '', formatTimestamp: () => '',
  hasVisibleTerminalText: () => false, loadTerminalContent: async () => '',
  terminalContentCache: new Map(), truncateText: (value: string) => value,
}));
jest.mock('./LazyTerminalStreamView', () => ({
  TerminalStreamView: ({ interactive, onInput }: { interactive: boolean; onInput: (value: string) => void }) =>
    <button disabled={!interactive} onClick={() => onInput('hello\r')}>Type into terminal</button>,
}));

afterEach(() => { cleanup(); mockSendInput.mockClear(); });
const event = { streamId: 'terminal-one', status: 'running', frames: [], annotations: [] };
const ownedEvent = { ...event, sessionId: 'chat-one', employeeId: 'owner-one', windowId: 'pty-one' };

test('a mounted terminal accepts input when its ownership context arrives and stops when it disappears', () => {
  const { rerender } = render(<TerminalLiveStreamWindow event={event as any} />);
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  rerender(<TerminalLiveStreamWindow event={ownedEvent as any} />);
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(screen.getByRole('button'));
  expect(mockSendInput).toHaveBeenCalledWith('hello\r');
  rerender(<TerminalLiveStreamWindow event={event as any} />);
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
});

test('terminal previews remain passive even with complete ownership context', () => {
  render(<TerminalLiveStreamWindow event={ownedEvent as any} variant="preview" />);
  expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole('button'));
  expect(mockSendInput).not.toHaveBeenCalled();
});
