/** @jest-environment jsdom */
const fetchJson = jest.fn();
let account = 'allen@aglit.ai';
jest.mock('../api/customer-host-transport', () => ({ isCustomerHostGuestView: () => false }));
jest.mock('../api/runtime-api', () => ({ getRuntimeAPI: () => ({ fetchJson }) }));
jest.mock('../config/remote-runtime', () => ({ getRemoteRuntime: () => ({ enabled: false }) }));
jest.mock('../config/api', () => ({ getRemoteDeviceId: () => null, getRemotePublicApiAuthHeaders: () => ({}), isRemoteAccessAuthReady: () => true, setPublicChatSessionOwnerToken: jest.fn() }));
jest.mock('../config/api-auth-storage', () => ({ getRemoteUserEmail: () => null }));
jest.mock('./remoteDeviceInventory', () => ({ loadRemoteDeviceInventory: jest.fn() }));
jest.mock('../api/scoped-remote-request', () => ({ requestScopedRemoteJson: jest.fn() }));
jest.mock('@aglit-ai/public-api-client/browser-native-bootstrap', () => ({ getNativeRemoteDeviceId: () => null, isNativeRemoteSessionContext: () => false }));
jest.mock('./providerSettingsStore', () => ({ useProviderSettingsStore: { getState: () => ({ showHiddenChats: false }) } }));
jest.mock('./remoteScopeStore', () => ({ useRemoteScopeStore: { getState: () => ({ enabled: false }) } }));
jest.mock('./remoteBootstrapStore', () => ({ useRemoteBootstrapStore: { getState: () => ({ remoteAccountLabel: account }) } }));
jest.mock('./sessionStreamingStore', () => ({ useSessionStreamingStore: { getState: () => ({ reconcileHistorySummaries: jest.fn() }) } }));

async function loadHistoryStore() {
  return (await import('./sessionHistoryStore')).useSessionHistoryStore;
}

beforeEach(() => {
  jest.resetModules();
  account = 'allen@aglit.ai';
  fetchJson.mockReset();
  fetchJson.mockImplementation(async (_method, path) => {
    const query = new URL(path, 'https://example.test').searchParams;
    const offset = Number(query.get('offset'));
    const limit = Number(query.get('limit'));
    return {
      summaries: Array.from({ length: limit }, (_, index) => ({ id: `chat-${offset + index}`, employeeId: query.get('employeeId') || 'default', title: `Chat ${offset + index}`, lastActivity: '2026-11-12T12:00:00Z' })),
      totalCount: 500,
      hasMore: true,
    };
  });
});

it('retains employee filters and all loaded pages on argument-free live refresh', async () => {
  const store = await loadHistoryStore();
  const options = { remoteAuthUserEmail: 'owner@example.test', employeeScope: { deviceId: 'device-a' } };
  await store.getState().loadRecentConversations(50, 'agent-a', 0, options);
  await store.getState().loadRecentConversations(50, 'agent-a', 50, options);
  expect(store.getState().summaries).toHaveLength(100);
  await store.getState().loadRecentConversations(undefined, undefined, undefined, { force: true });
  const query = new URL(fetchJson.mock.calls.at(-1)[1], 'https://example.test').searchParams;
  expect(query.get('limit')).toBe('100');
  expect(query.get('offset')).toBe('0');
  expect(query.get('employeeId')).toBe('agent-a');
  expect(query.get('remoteAuthUserEmail')).toBe('owner@example.test');
  expect(store.getState().summaries).toHaveLength(100);
  expect(store.getState().nextOffset).toBe(100);
});

it('does not let live refresh replace an in-flight next page', async () => {
  const store = await loadHistoryStore();
  await store.getState().loadRecentConversations(50, 'agent-a', 0);
  const response = await fetchJson('GET', '/chats?offset=50&limit=50&employeeId=agent-a');
  fetchJson.mockClear();
  let resolve!: (value: unknown) => void;
  fetchJson.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const page = store.getState().loadRecentConversations(50, 'agent-a', 50);
  const refresh = store.getState().loadRecentConversations(undefined, undefined, undefined, { force: true });
  expect(fetchJson).toHaveBeenCalledTimes(1);
  resolve(response);
  await Promise.all([page, refresh]);
  expect(store.getState().summaries).toHaveLength(100);
  expect(store.getState().nextOffset).toBe(100);
});

it('does not inherit another account’s active query', async () => {
  const store = await loadHistoryStore();
  await store.getState().loadRecentConversations(50, 'agent-a', 0);
  account = 'another@example.test';
  await store.getState().loadRecentConversations(undefined, undefined, undefined, { force: true });
  const query = new URL(fetchJson.mock.calls.at(-1)[1], 'https://example.test').searchParams;
  expect(query.get('employeeId')).toBeNull();
  expect(query.get('limit')).toBe('10');
});

it('refreshes the query restored from cache instead of the last network query', async () => {
  const store = await loadHistoryStore();
  await store.getState().loadRecentConversations(50, 'agent-a', 0);
  await store.getState().loadRecentConversations(10, 'agent-b', 0);
  await store.getState().loadRecentConversations(50, 'agent-a', 0);
  expect(fetchJson).toHaveBeenCalledTimes(2);
  await store.getState().loadRecentConversations(undefined, undefined, undefined, { force: true });
  const query = new URL(fetchJson.mock.calls.at(-1)[1], 'https://example.test').searchParams;
  expect(query.get('employeeId')).toBe('agent-a');
  expect(query.get('limit')).toBe('50');
});
