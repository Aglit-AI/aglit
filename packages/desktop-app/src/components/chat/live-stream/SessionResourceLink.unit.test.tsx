import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { useFocusedLiveStreamStore } from '../../../stores/focusedLiveStreamStore';
import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { focusLiveStreamPreviewTarget } from '../tool-previews/preview-focus';
import { SessionResourceLink } from './SessionResourceLink';
import { parseSessionResourceUri } from './sessionResourceUri';

jest.mock('../../../stores/liveStreamStore', () => ({
  useLiveStreamStore: { getState: jest.fn() },
  isTerminalStream: (stream: { appId?: string }) => stream.appId === 'terminal',
  isDesktopStream: (stream: { appId?: string }) => stream.appId === 'desktop',
}));
jest.mock('../../../stores/focusedLiveStreamStore', () => ({
  useFocusedLiveStreamStore: { getState: jest.fn() },
}));
jest.mock('../tool-previews/preview-focus', () => ({ focusLiveStreamPreviewTarget: jest.fn() }));
const scope = { agentId: 'agent', sessionId: 'session', workspaceId: 'workspace' };
const stream = { agentId: 'agent', sessionId: 'session', streamId: 'browser:42', tabId: 42 };
const select = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  (useLiveStreamStore.getState as jest.Mock).mockReturnValue({
    streams: { session: { 'browser:42': stream } },
  });
  (useFocusedLiveStreamStore.getState as jest.Mock).mockReturnValue({ focusStream: select });
  (focusLiveStreamPreviewTarget as jest.Mock).mockResolvedValue(true);
});
it.each([
  '/session-resources/agent/session/%ZZ',
  '/session-resources/agent/session/%2Fetc',
  '/session-resources/agent/session/..',
  '/session-resources/agent/session/stream?tabId=1',
  'https://evil/session-resources/agent/session/stream',
])('rejects malformed or external resource references %s', href => {
  expect(parseSessionResourceUri(href)).toBeNull();
});
it('selects the exact existing stream and delegates native focus with current scope', async () => {
  render(
    <SessionResourceLink scope={scope} href="/session-resources/agent/session/browser%3A42">
      Open browser
    </SessionResourceLink>
  );
  fireEvent.click(screen.getByRole('link'));
  await waitFor(() =>
    expect(focusLiveStreamPreviewTarget).toHaveBeenCalledWith({ stream, ...scope })
  );
  expect(select).toHaveBeenCalledWith({
    sessionId: 'session',
    streamId: 'browser:42',
    source: 'session_resource_link',
  });
});
it.each([
  '/session-resources/other/session/browser%3A42',
  '/session-resources/agent/other/browser%3A42',
  '/session-resources/agent/session/missing',
])('does not dispatch or select unavailable/cross-scope resources %s', href => {
  render(
    <SessionResourceLink scope={scope} href={href}>
      Open browser
    </SessionResourceLink>
  );
  fireEvent.click(screen.getByRole('link'));
  expect(screen.getByRole('status')).toHaveTextContent(/not available|no longer available/);
  expect(focusLiveStreamPreviewTarget).not.toHaveBeenCalled();
  expect(select).not.toHaveBeenCalled();
});
it('reports native focus failure without creating another resource', async () => {
  (focusLiveStreamPreviewTarget as jest.Mock).mockRejectedValue(new Error('closed'));
  render(
    <SessionResourceLink scope={scope} href="/session-resources/agent/session/browser%3A42">
      Open browser
    </SessionResourceLink>
  );
  fireEvent.click(screen.getByRole('link'));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('could not be brought'));
});

it.each(['terminal', 'desktop'])(
  'selects existing %s control without opening a native replacement',
  async appId => {
    (useLiveStreamStore.getState as jest.Mock).mockReturnValue({
      streams: { session: { 'browser:42': { ...stream, appId } } },
    });
    render(
      <SessionResourceLink scope={scope} href="/session-resources/agent/session/browser%3A42">
        Open control
      </SessionResourceLink>
    );
    fireEvent.click(screen.getByRole('link'));
    expect(select).toHaveBeenCalledWith({
      sessionId: 'session',
      streamId: 'browser:42',
      source: 'session_resource_link',
    });
    expect(focusLiveStreamPreviewTarget).not.toHaveBeenCalled();
    expect(screen.queryByRole('status')).toBeNull();
  }
);
