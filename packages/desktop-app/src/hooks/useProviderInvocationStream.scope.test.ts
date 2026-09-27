import { runtimeAPI } from '../api/runtime-api';
import { streamProviderInvocation } from './useProviderInvocationStream';

jest.mock('../api/runtime-api', () => ({ runtimeAPI: {
  getContext: jest.fn(() => 'remote'),
  getProviderStreamUrl: jest.fn(() => 'https://console.aglit.ai/chats/stream'),
  fetchRaw: jest.fn(),
  tryGetSecurityDerivedAesKeyBase64: jest.fn(async () => null),
} }));
jest.mock('../config/api', () => ({ getPublicChatAuthSessionId: jest.fn() }));
jest.mock('../utils/symmetricCrypto', () => ({}));

it.each(['mike-device', 'device with spaces'])('sends the open chat to its own device %s', async deviceId => {
  (runtimeAPI.fetchRaw as jest.Mock).mockResolvedValue({
    ok: true, headers: { get: () => null },
    body: { getReader: () => ({ read: async () => ({ done: true }) }) },
  });
  await streamProviderInvocation({
    agentId: 'aglit-mike-agent', deviceId,
    body: { query: 'Continue', sessionId: 'mike-chat' }, onEvent: jest.fn(),
  });
  expect(runtimeAPI.fetchRaw).toHaveBeenLastCalledWith(
    'POST', `/chats/stream?deviceId=${encodeURIComponent(deviceId)}`,
    expect.objectContaining({ agentId: 'aglit-mike-agent', sessionId: 'mike-chat' }),
    expect.objectContaining({ sessionId: 'mike-chat' })
  );
});
