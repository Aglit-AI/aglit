import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';

import { runtimeAPI } from '../api/runtime-api';
import { useNotificationActionCount } from './useNotificationActionCount';

let mockSessions: Record<string, unknown> = {};
jest.mock('../stores/sessionStreamingStore', () => ({
  useSessionStreamingStore: (select: (state: unknown) => unknown) => select({ activeSessions: mockSessions }),
}));
jest.mock('../stores/webChatDockStore', () => ({
  useWebChatDockStore: (select: (state: unknown) => unknown) => select({ accountScopeKey: 'account-a' }),
}));
jest.mock('../api/runtime-api', () => ({ runtimeAPI: { listApprovalOversight: jest.fn() } }));
const read = runtimeAPI.listApprovalOversight as jest.Mock;
const request = (id: string, sessionId = 'one', kind = 'approval') => ({
  id, sessionId, employeeId: 'employee', deviceId: 'device', kind,
});
function setup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const wrapper = ({ children }: PropsWithChildren) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return renderHook(() => useNotificationActionCount('device'), { wrapper });
}
beforeEach(() => { mockSessions = {}; read.mockReset(); });

test('counts requests rather than chats, deduplicates identities, and includes ordinary replies', async () => {
  mockSessions = {
    one: { employeeId: 'employee', deviceId: 'device', hasPendingApproval: true },
    two: { employeeId: 'employee', deviceId: 'device', awaitingUserMessage: true },
    other: { employeeId: 'employee', deviceId: 'other-device', hasPendingApproval: true },
    running: { employeeId: 'employee', deviceId: 'device', executionStatus: 'running' },
    ended: { employeeId: 'employee', deviceId: 'device', executionStatus: 'completed', awaitingUserMessage: true },
  };
  read.mockImplementation(async (sessionId: string) => ({ items: sessionId === 'one'
    ? [request('a'), request('b'), request('a')] : [] }));
  const { result } = setup();
  await waitFor(() => expect(result.current.count).toBe(3));
  expect(read).toHaveBeenCalledTimes(2);
});

test('does not double-count a structured question as an ordinary reply', async () => {
  mockSessions = { one: { employeeId: 'employee', awaitingUserMessage: true } };
  read.mockResolvedValue({ items: [request('question', 'one', 'clarification')] });
  const { result } = setup();
  await waitFor(() => expect(result.current.count).toBe(1));
});

test('does not invent a count when the original inventory cannot be read or changes scope', async () => {
  mockSessions = { one: { employeeId: 'employee', hasPendingApproval: true } };
  read.mockResolvedValue({ items: [{ ...request('foreign'), deviceId: 'another-device' }] });
  const { result } = setup();
  await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
  await act(async () => { await result.current.refresh(); });
  expect(result.current.count).toBeUndefined();
});

test('refresh removes resolved approvals, and no pending chats requires no inventory scan', async () => {
  mockSessions = { one: { employeeId: 'employee', hasPendingApproval: true } };
  read.mockResolvedValue({ items: [request('a')] });
  const { result, rerender } = setup();
  await waitFor(() => expect(result.current.count).toBe(1));
  read.mockResolvedValue({ items: [] });
  await act(async () => { await result.current.refresh(); });
  await waitFor(() => expect(result.current.count).toBe(0));
  mockSessions = {};
  read.mockClear();
  rerender();
  expect(result.current.count).toBe(0);
  expect(read).not.toHaveBeenCalled();
});
