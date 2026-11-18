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
jest.mock('../dialog/ActivityStreamDialog', () => ({
  ActivityStreamDialog: ({ audit, deviceId }: { audit: boolean; deviceId: string }) => <div role="dialog" data-mode={audit ? 'audit' : 'live'} data-device={deviceId}>Target viewer</div>,
}));
jest.mock('../dialog/TerminalMirroringDialog', () => ({ TerminalMirroringDialog: () => null }));
const scope = { employeeId: 'owner-one', sessionId: 'chat-one', deviceId: 'target-device' };
const href = '/session-resources/owner-one/chat-one/browser-one?deviceId=target-device';
beforeEach(() => mockFocus.mockReset());

test('opens the live viewer only after the exact saved target is focused', async () => {
  let finish!: (value: boolean) => void;
  mockFocus.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  render(<SessionResourceLink href={href} scope={scope}>Open browser</SessionResourceLink>);
  fireEvent.click(screen.getByRole('link'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(mockFocus).toHaveBeenCalledWith({ stream: mockStream, ...scope });
  finish(true);
  const dialog = await screen.findByRole('dialog');
  expect(dialog.getAttribute('data-mode')).toBe('live');
  expect(dialog.getAttribute('data-device')).toBe('target-device');
});

test('reports a failed focus without presenting an unrelated live target', async () => {
  mockFocus.mockResolvedValue(false);
  render(<SessionResourceLink href={href} scope={scope}>Open browser</SessionResourceLink>);
  fireEvent.click(screen.getByRole('link'));
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Could not focus'));
  expect(screen.queryByRole('dialog')).toBeNull();
});
