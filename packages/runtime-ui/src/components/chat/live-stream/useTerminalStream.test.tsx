import { renderHook, waitFor } from '@testing-library/react';
import { useTerminalStream } from './useTerminalStream';

const mockFetchRaw = jest.fn();
jest.mock('../../../api/runtime-api', () => ({
  runtimeAPI: {
    getContext: () => 'remote',
    fetchRaw: (...args: unknown[]) => mockFetchRaw(...args),
    tryGetSecurityDerivedAesKeyBase64: async () => null,
  },
}));
jest.mock('../../../config/api', () => ({
  getApiUrl: (path: string) => path,
  getRemoteDeviceId: () => 'chat-device',
  isRemoteChatPagePath: () => true,
}));
jest.mock('../../../api/customer-host-transport', () => ({ isCustomerHostGuestView: () => false }));
jest.mock('../../../api/private-native-runtime', () => ({ isMobileNativeRuntimeView: () => false }));
jest.mock('../../../utils/remoteWorkspaceAuthParams', () => ({
  buildRemoteDeviceAuthQuery: (scope: { deviceId: string }) => scope,
}));
jest.mock('../../../utils/debugFlags', () => ({ ENABLE_SESSION_DEBUG_LOGS: false }));

beforeEach(() => {
  mockFetchRaw.mockReset();
  const meta = document.createElement('meta');
  meta.name = 'aglit-remote-employee-id';
  meta.content = 'chat-owner';
  document.head.appendChild(meta);
  mockFetchRaw.mockResolvedValue({ ok: false, status: 404, body: null });
});
afterEach(() => document.querySelector('meta[name="aglit-remote-employee-id"]')?.remove());

test('connects to the explicit terminal owner instead of the surrounding chat owner', async () => {
  const { result } = renderHook(() => useTerminalStream({
    sessionId: 'terminal-chat', streamId: 'terminal-one', employeeId: 'terminal-owner',
    metadata: { deviceId: 'terminal-device' },
  }));
  await waitFor(() => expect(result.current.status).toBe('ended'));
  const query = new URL(mockFetchRaw.mock.calls[0][1], 'https://example.test').searchParams;
  expect(query.get('employeeId')).toBe('terminal-owner');
  expect(query.get('deviceId')).toBe('terminal-device');
  expect(query.get('sessionId')).toBe('terminal-chat');
  expect(mockFetchRaw).toHaveBeenCalledTimes(1);
});

test('preserves the terminal metadata owner and treats a missing PTY as ended', async () => {
  const { result } = renderHook(() => useTerminalStream({
    sessionId: 'terminal-chat', streamId: 'terminal-one', employeeId: 'fallback-owner',
    metadata: { deviceId: 'terminal-device', employeeId: 'saved-owner' },
  }));
  await waitFor(() => expect(result.current.status).toBe('ended'));
  expect(mockFetchRaw.mock.calls[0][1]).toContain('employeeId=saved-owner');
});
