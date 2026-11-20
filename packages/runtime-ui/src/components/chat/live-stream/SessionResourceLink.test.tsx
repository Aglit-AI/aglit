import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SessionResourceLink } from './SessionResourceLink';

const mockFocus = jest.fn();
const mockStream = { streamId: 'browser-one', appId: 'browser', type: 'browser', status: 'running', sessionId: 'chat-one', employeeId: 'owner-one' };
jest.mock('../../../api/runtime-api', () => ({ getRuntimeAPI: () => ({}) }));
jest.mock('../../../hooks/useToolsAPI', () => ({ executeTool: jest.fn() }));
jest.mock('../../../stores/liveStreamStore', () => ({
  isDesktopStream: () => false,
  isTerminalStream: () => false,
  useLiveStreamStore: { getState: () => ({ streams: { 'chat-one': { 'browser-one': mockStream } } }) },
}));
jest.mock('../dialog/chatDialogStateLiveStreams', () => ({ snapshotToLiveStreamEvent: jest.fn() }));
jest.mock('../tool-previews/preview-focus', () => ({ focusLiveStreamPreviewTarget: (...args: unknown[]) => mockFocus(...args) }));
jest.mock('../dialog/TerminalMirroringDialog', () => ({ TerminalMirroringDialog: () => null }));
const scope = { employeeId: 'owner-one', sessionId: 'chat-one', deviceId: 'target-device' };
const href = '/session-resources/owner-one/chat-one/browser-one?deviceId=target-device';
beforeEach(() => mockFocus.mockReset());

test('opens the mounted device stage only after the exact saved target is focused', async () => {
  let finish!: (value: boolean) => void;
  const selections: CustomEvent[] = [];
  const selectStage = (event: Event) => {
    selections.push(event as CustomEvent);
    event.preventDefault();
  };
  window.addEventListener('aglit-session-event-chat-one', selectStage);
  mockFocus.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  render(<SessionResourceLink href={href} scope={scope}>Open browser</SessionResourceLink>);
  fireEvent.click(screen.getByRole('link'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(mockFocus).toHaveBeenCalledWith({ stream: mockStream, ...scope, reveal: false });
  expect(selections).toHaveLength(0);
  finish(true);
  await waitFor(() => expect(selections).toHaveLength(1));
  expect(selections[0].detail).toEqual({
    type: 'live_stream_expand', streamId: 'browser-one',
    targetSessionId: 'chat-one', targetDeviceId: 'target-device',
  });
  expect(screen.queryByRole('dialog')).toBeNull();
  window.removeEventListener('aglit-session-event-chat-one', selectStage);
});

test('reports a failed focus without presenting an unrelated live target', async () => {
  mockFocus.mockResolvedValue(false);
  render(<SessionResourceLink href={href} scope={scope}>Open browser</SessionResourceLink>);
  fireEvent.click(screen.getByRole('link'));
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Could not focus'));
  expect(screen.queryByRole('dialog')).toBeNull();
});
