import type { SessionConversation } from '@aglit-ai/types';

import { resolveChatDialogDeviceId, resolveSessionActionDeviceId } from './resolveSessionActionDeviceId';

describe('session action device routing', () => {
  const ownerConversation = {
    sessionContext: { deviceId: 'owner-device' },
  } as unknown as SessionConversation;

  it('uses the persisted session owner even when another employee is selected', () => {
    expect(resolveSessionActionDeviceId(ownerConversation, null, 'selected-device')).toBe(
      'owner-device'
    );
    expect(resolveChatDialogDeviceId('owner-device', 'selected-device', true)).toBe(
      'owner-device'
    );
  });

  it('does not route an existing unbound chat to the selected employee', () => {
    expect(resolveChatDialogDeviceId(null, 'selected-device', true)).toBeNull();
    expect(resolveSessionActionDeviceId(null, null, null)).toBeNull();
  });

  it('uses selection only when starting a new chat', () => {
    expect(resolveChatDialogDeviceId(null, 'selected-device', false)).toBe('selected-device');
  });
});