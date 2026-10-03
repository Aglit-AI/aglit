import { describe, expect, it } from '@jest/globals';
import {
  resolveVerifiedNotificationSource,
  disabledNotificationPreference,
} from '../notification-preference-policy';

describe('verified notification source preferences', () => {
  const prefs = {
    notificationsFromICs: false,
    notificationsFromManagers: true,
    crossAgentCommunication: false,
    taskCreated: true,
  };
  it('derives source from the signed device when workspace metadata is omitted', () => {
    expect(resolveVerifiedNotificationSource('ecc0ab8810cb1ebf', undefined)).toMatchObject({
      role: 'ic',
      agentId: 'aglit-eglit-agent',
      manager: { agentId: 'aglit-mike-agent' },
    });
    expect(() => resolveVerifiedNotificationSource('ecc0ab8810cb1ebf', 'unrelated')).toThrow();
    expect(
      resolveVerifiedNotificationSource(undefined, '5c380cb04542b8c3a1d56ae108cd7c7d')
    ).toBeUndefined();
  });
  it('applies source and communication toggles independently', () => {
    const ic = resolveVerifiedNotificationSource('ecc0ab8810cb1ebf', undefined);
    const manager = resolveVerifiedNotificationSource(
      '17c125cde5b5f413',
      '5c380cb04542b8c3a1d56ae108cd7c7d'
    );
    expect(disabledNotificationPreference(prefs, ic, 'task_created')).toBe('notificationsFromICs');
    expect(disabledNotificationPreference(prefs, manager, 'task_created')).toBeUndefined();
    expect(disabledNotificationPreference(prefs, manager, 'agent_message')).toBe(
      'crossAgentCommunication'
    );
    expect(
      disabledNotificationPreference({ ...prefs, taskCreated: false }, manager, 'task_created')
    ).toBe('taskCreated');
    expect(
      disabledNotificationPreference(
        { ...prefs, notificationsFromManagers: false },
        manager,
        'chat_reply'
      )
    ).toBe('notificationsFromManagers');
  });
});
