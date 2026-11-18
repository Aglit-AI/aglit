import { readLegacyNativeChatDevice } from './legacyNativeDockChat';
import type { NativeChatReadBridge, NativeChatReadReceipt, NativeChatReadScope } from '../../../desktop-app/shared/native/native-chat-read';

const scope: NativeChatReadScope = { kind: 'native-local', namespace: 'original-renderer', epoch: 1 };
const chat = { sessionId: 'saved', employeeId: 'owner' };
function fixture() {
  const receipt: NativeChatReadReceipt = { ...scope, ...chat, deviceId: 'original-device' };
  const data = { success: true, conversation: { id: chat.sessionId, employeeId: chat.employeeId, sessionContext: { deviceId: receipt.deviceId } } };
  const bridge: NativeChatReadBridge = { scope: jest.fn(() => scope), read: jest.fn(async () => ({ data, receipt })), onInvalidated: () => () => {} };
  return { receipt, data, bridge };
}
it('recovers the original device through a metadata-only canonical native read', async () => {
  const { bridge } = fixture();
  await expect(readLegacyNativeChatDevice(bridge, scope, chat)).resolves.toBe('original-device');
  expect(bridge.read).toHaveBeenCalledWith({ path: '/chats/saved?employeeId=owner&includeMessages=false&includeToolExecutions=false' });
});
it.each(['owner', 'session', 'device', 'namespace', 'epoch', 'denied', 'missing-receipt', 'changed-scope'])('does not migrate a legacy hint with %s mismatch', async mismatch => {
  const { receipt, data, bridge } = fixture();
  if (mismatch === 'owner') data.conversation.employeeId = 'other';
  if (mismatch === 'session') data.conversation.id = 'other';
  if (mismatch === 'device') data.conversation.sessionContext.deviceId = 'other';
  if (mismatch === 'namespace') receipt.namespace = 'other';
  if (mismatch === 'epoch') receipt.epoch++;
  if (mismatch === 'denied') data.success = false;
  if (mismatch === 'missing-receipt') (bridge.read as jest.Mock).mockResolvedValue({ data, receipt: null });
  if (mismatch === 'changed-scope') (bridge.scope as jest.Mock).mockReturnValueOnce(scope).mockReturnValue({ ...scope, epoch: 2 });
  await expect(readLegacyNativeChatDevice(bridge, scope, chat)).resolves.toBeNull();
});
