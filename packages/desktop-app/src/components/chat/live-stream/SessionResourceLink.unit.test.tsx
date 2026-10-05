import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { getRuntimeAPI } from '../../../api/runtime-api';
import { useFocusedLiveStreamStore } from '../../../stores/focusedLiveStreamStore';
import { useLiveStreamStore } from '../../../stores/liveStreamStore';
import { useParticipantDesktopSelectionStore } from '../../../stores/participantDesktopSelectionStore';
import { selectMiniChatDesktop } from '../multi-chat/miniChatNavigation';
import { focusLiveStreamPreviewTarget } from '../tool-previews/preview-focus';
import { SessionResourceLink } from './SessionResourceLink';
import { parseSessionResourceUri } from './sessionResourceUri';

jest.mock('../multi-chat/miniChatNavigation', () => ({
  selectMiniChatDesktop: jest.fn(),
}));
jest.mock('../../../hooks/useToolsAPI', () => ({ executeTool: jest.fn() }));
jest.mock('../dialog/TerminalMirroringDialog', () => ({
  TerminalMirroringDialog: (props: any) => (
    <div role="dialog" aria-label="Terminal">
      <output data-testid="terminal-target">{JSON.stringify(props.initialTerminalSession)}</output>
      <output data-testid="terminal-device">{props.deviceId}</output>
      <output data-testid="terminal-can-launch">{String(props.allowSessionActions)}</output>
      <button onClick={props.onClose}>Close terminal</button>
    </div>
  ),
}));

jest.mock('../../../stores/liveStreamStore', () => ({
  useLiveStreamStore: { getState: jest.fn() },
  isTerminalStream: (stream: { appId?: string }) => stream.appId === 'terminal',
  isDesktopStream: (stream: { appId?: string }) => stream.appId === 'desktop',
}));
jest.mock('../../../stores/focusedLiveStreamStore', () => ({
  useFocusedLiveStreamStore: { getState: jest.fn() },
}));
jest.mock('../tool-previews/preview-focus', () => ({
  focusLiveStreamPreviewTarget: jest.fn(),
}));
jest.mock('../../../api/runtime-api', () => ({ getRuntimeAPI: jest.fn() }));
jest.mock('../dialog/chatDialogStateLiveStreams', () => ({
  snapshotToLiveStreamEvent: (snapshot: unknown) => snapshot,
}));
const scope = {
  agentId: 'agent',
  sessionId: 'session',
  workspaceId: 'workspace',
};
const stream = {
  agentId: 'agent',
  sessionId: 'session',
  streamId: 'browser:42',
  tabId: 42,
};
const select = jest.fn();
const getLiveStreamState = jest.fn();
const hydrateStreams = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  (useLiveStreamStore.getState as jest.Mock).mockReturnValue({
    streams: { session: { 'browser:42': stream } },
    hydrateStreams,
  });
  (useFocusedLiveStreamStore.getState as jest.Mock).mockReturnValue({
    focusStream: select,
  });
  (focusLiveStreamPreviewTarget as jest.Mock).mockResolvedValue(true);
  (getRuntimeAPI as jest.Mock).mockReturnValue({ getLiveStreamState });
  getLiveStreamState.mockResolvedValue({});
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
    expect(focusLiveStreamPreviewTarget).toHaveBeenCalledWith({
      stream,
      ...scope,
    })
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
])('does not dispatch or select unavailable/cross-scope resources %s', async href => {
  render(
    <SessionResourceLink scope={scope} href={href}>
      Open browser
    </SessionResourceLink>
  );
  fireEvent.click(screen.getByRole('link'));
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent(/not available|no longer available/)
  );
  expect(focusLiveStreamPreviewTarget).not.toHaveBeenCalled();
  expect(select).not.toHaveBeenCalled();
});
it('recovers the exact published target after a chat reload', async () => {
  (useLiveStreamStore.getState as jest.Mock).mockReturnValue({
    streams: {},
    hydrateStreams,
  });
  getLiveStreamState.mockResolvedValue({ 'browser:42': stream });
  render(
    <SessionResourceLink scope={scope} href="/session-resources/agent/session/browser%3A42">
      Open browser
    </SessionResourceLink>
  );
  fireEvent.click(screen.getByRole('link'));
  await waitFor(() =>
    expect(focusLiveStreamPreviewTarget).toHaveBeenCalledWith({
      stream,
      ...scope,
    })
  );
  expect(getLiveStreamState).toHaveBeenCalledWith('session', 'agent', 'workspace', undefined);
  expect(hydrateStreams).toHaveBeenCalledWith('session', [stream], 'agent');
});
it('does not adopt a foreign target returned during recovery', async () => {
  (useLiveStreamStore.getState as jest.Mock).mockReturnValue({
    streams: {},
    hydrateStreams,
  });
  getLiveStreamState.mockResolvedValue({
    'browser:42': { ...stream, sessionId: 'other' },
  });
  render(
    <SessionResourceLink scope={scope} href="/session-resources/agent/session/browser%3A42">
      Open browser
    </SessionResourceLink>
  );
  fireEvent.click(screen.getByRole('link'));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('no longer available'));
  expect(hydrateStreams).not.toHaveBeenCalled();
  expect(focusLiveStreamPreviewTarget).not.toHaveBeenCalled();
});
it('allows retry after a failed lookup without duplicate concurrent requests', async () => {
  (useLiveStreamStore.getState as jest.Mock).mockReturnValue({
    streams: {},
    hydrateStreams,
  });
  getLiveStreamState.mockRejectedValueOnce(new Error('offline'));
  render(
    <SessionResourceLink scope={scope} href="/session-resources/agent/session/browser%3A42">
      Open browser
    </SessionResourceLink>
  );
  fireEvent.click(screen.getByRole('link'));
  fireEvent.click(screen.getByRole('link'));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Try the link again'));
  expect(getLiveStreamState).toHaveBeenCalledTimes(1);
  getLiveStreamState.mockResolvedValue({ 'browser:42': stream });
  fireEvent.click(screen.getByRole('link'));
  await waitFor(() => expect(focusLiveStreamPreviewTarget).toHaveBeenCalledTimes(1));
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

it.each(['desktop'])(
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

it('opens the exact terminal dialog without changing the employee stage', async () => {
  const terminal = { ...stream, appId: 'terminal', windowId: 'pty-exact' };
  (useLiveStreamStore.getState as jest.Mock).mockReturnValue({
    streams: { session: { 'browser:42': terminal } },
  });
  render(
    <SessionResourceLink
      scope={{ ...scope, deviceId: 'device' }}
      href="/session-resources/agent/session/browser%3A42?deviceId=device"
    >
      Open terminal
    </SessionResourceLink>
  );
  fireEvent.click(screen.getByRole('link'));
  await screen.findByRole('dialog', { name: 'Terminal' });
  expect(JSON.parse(screen.getByTestId('terminal-target').textContent!)).toEqual({
    sessionId: 'session',
    streamId: 'browser:42',
    terminalSessionId: 'pty-exact',
    agentId: 'agent',
  });
  expect(screen.getByTestId('terminal-device')).toHaveTextContent('device');
  expect(screen.getByTestId('terminal-can-launch')).toHaveTextContent('false');
  expect(selectMiniChatDesktop).not.toHaveBeenCalled();
  expect(select).not.toHaveBeenCalled();
  expect(focusLiveStreamPreviewTarget).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Close terminal' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(screen.getByRole('link'));
  await screen.findByRole('dialog', { name: 'Terminal' });
});

it('opens an authorized participant terminal with the participant session and device', async () => {
  const employee = {
    agentId: 'employee',
    sessionId: 'employee-chat',
    deviceId: 'employee-device',
  };
  (getRuntimeAPI as jest.Mock).mockReturnValue({
    requestEndpoint: jest.fn().mockResolvedValue({ participants: [employee] }),
    getLiveStreamState: jest.fn().mockResolvedValue({
      'terminal-exact': {
        ...employee,
        appId: 'terminal',
        streamId: 'terminal-exact',
        windowId: 'pty-exact',
      },
    }),
  });
  render(
    <SessionResourceLink
      scope={{ ...scope, deviceId: 'manager-device' }}
      href="/session-resources/employee/employee-chat/terminal-exact?deviceId=employee-device"
    >
      Open employee terminal
    </SessionResourceLink>
  );
  fireEvent.click(screen.getByRole('link'));
  await screen.findByRole('dialog', { name: 'Terminal' });
  expect(JSON.parse(screen.getByTestId('terminal-target').textContent!)).toEqual({
    sessionId: 'employee-chat',
    streamId: 'terminal-exact',
    terminalSessionId: 'pty-exact',
    agentId: 'employee',
  });
  expect(screen.getByTestId('terminal-device')).toHaveTextContent('employee-device');
  expect(selectMiniChatDesktop).not.toHaveBeenCalled();
});

it('selects the authorized employee device before focusing its exact tab', async () => {
  const origin = { ...scope, deviceId: 'manager-device' };
  const employee = {
    agentId: 'employee',
    sessionId: 'employee-chat',
    deviceId: 'employee-device',
  };
  const employeeStream = { ...stream, ...employee };
  (getRuntimeAPI as jest.Mock).mockReturnValue({
    requestEndpoint: jest.fn().mockResolvedValue({ participants: [employee] }),
    getLiveStreamState: jest.fn().mockResolvedValue({ 'browser:42': employeeStream }),
  });
  render(
    <SessionResourceLink
      scope={origin}
      href="/session-resources/employee/employee-chat/browser%3A42"
    >
      Open employee tab
    </SessionResourceLink>
  );
  fireEvent.click(screen.getByRole('link'));
  await waitFor(() =>
    expect(focusLiveStreamPreviewTarget).toHaveBeenCalledWith({
      stream: employeeStream,
      ...origin,
      ...employee,
    })
  );
  expect(
    useParticipantDesktopSelectionStore.getState().selections[
      JSON.stringify([origin.sessionId, origin.agentId, origin.workspaceId, origin.deviceId])
    ]
  ).toBe('employee-device');
  expect(select).toHaveBeenCalledWith({
    sessionId: 'employee-chat',
    streamId: 'browser:42',
    source: 'session_resource_link',
  });
});

it('parses an explicit device reference while preserving legacy links', () => {
  expect(
    parseSessionResourceUri('/session-resources/employee/session/browser%3A42?deviceId=device-2')
  ).toEqual({
    agentId: 'employee',
    sessionId: 'session',
    streamId: 'browser:42',
    deviceId: 'device-2',
  });
});
it.each(['', '%2Fetc', '%ZZ', 'device&deviceId=other', 'device&workspaceId=other'])(
  'rejects malformed or ambiguous device references %s',
  deviceId => {
    expect(
      parseSessionResourceUri(`/session-resources/agent/session/browser?deviceId=${deviceId}`)
    ).toBeNull();
  }
);
it('rejects a device mismatch even when agent and session match an authorized participant', async () => {
  const requestEndpoint = jest.fn().mockResolvedValue({
    participants: [{ agentId: 'agent', sessionId: 'session', deviceId: 'allowed-device' }],
  });
  (getRuntimeAPI as jest.Mock).mockReturnValue({
    requestEndpoint,
    getLiveStreamState,
  });
  render(
    <SessionResourceLink
      scope={{ ...scope, deviceId: 'manager-device' }}
      href="/session-resources/agent/session/browser%3A42?deviceId=foreign-device"
    >
      Open record
    </SessionResourceLink>
  );
  fireEvent.click(screen.getByRole('link'));
  await waitFor(() =>
    expect(screen.getByRole('status')).toHaveTextContent('not available to this chat')
  );
  expect(getLiveStreamState).not.toHaveBeenCalled();
  expect(focusLiveStreamPreviewTarget).not.toHaveBeenCalled();
  expect(select).not.toHaveBeenCalled();
});
it('loads an explicitly authorized device instead of using a same-id cached resource', async () => {
  const employee = { ...scope, deviceId: 'employee-device' };
  const remoteStream = { ...stream, tabId: 99 };
  (getRuntimeAPI as jest.Mock).mockReturnValue({
    requestEndpoint: jest.fn().mockResolvedValue({ participants: [employee] }),
    getLiveStreamState: getLiveStreamState.mockResolvedValue({
      'browser:42': remoteStream,
    }),
  });
  render(
    <SessionResourceLink
      scope={{ ...scope, deviceId: 'manager-device' }}
      href="/session-resources/agent/session/browser%3A42?deviceId=employee-device"
    >
      Open record
    </SessionResourceLink>
  );
  fireEvent.click(screen.getByRole('link'));
  await waitFor(() =>
    expect(focusLiveStreamPreviewTarget).toHaveBeenCalledWith({
      stream: remoteStream,
      ...employee,
    })
  );
  expect(getLiveStreamState).toHaveBeenCalledWith(
    'session',
    'agent',
    'workspace',
    'employee-device'
  );
});
