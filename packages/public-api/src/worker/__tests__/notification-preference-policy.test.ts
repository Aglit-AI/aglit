import { describe, expect, it } from '@jest/globals';

import {
  disabledNotificationPreference,
  resolveVerifiedNotificationSource,
} from '../notification-preference-policy';

describe('verified notification source preferences', () => {
  const prefs = {
    notificationsFromICs: false,
    notificationsFromManagers: true,
    crossAgentCommunication: false,
    taskCreated: true,
  };
  it('derives source without workspace metadata', () => {
    expect(resolveVerifiedNotificationSource('ecc0ab8810cb1ebf')).toMatchObject({
      role: 'ic',
      agentId: 'aglit-eglit-agent',
    });
    expect(resolveVerifiedNotificationSource(undefined, 'aglit-miki-agent')).toBeUndefined();
  });
  it('resolves Miki by the canonical agent on the signed device', () => {
    const device = '9ebc83c5d85d7b0e';
    expect(() => resolveVerifiedNotificationSource(device)).toThrow();
    for (const agent of ['aglit-miki-agent', 'miki-lucas-agent']) {
      expect(resolveVerifiedNotificationSource(device, agent)).toMatchObject({
        deviceId: device,
        agentId: agent,
      });
    }
  });
  it('rejects forged or cross-device agents', () => {
    for (const agent of ['aglit-mike-agent', 'unknown']) {
      expect(() => resolveVerifiedNotificationSource('9ebc83c5d85d7b0e', agent)).toThrow();
    }
    expect(() =>
      resolveVerifiedNotificationSource('ecc0ab8810cb1ebf', 'aglit-miki-agent')
    ).toThrow();
  });
  it('applies source and communication toggles independently', () => {
    const ic = resolveVerifiedNotificationSource('ecc0ab8810cb1ebf');
    const manager = resolveVerifiedNotificationSource('17c125cde5b5f413', 'aglit-mike-agent');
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
