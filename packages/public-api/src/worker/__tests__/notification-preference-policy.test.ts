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
  it('resolves Miki completion events from the agent assigned to the signed shared device', () => {
    const device = '9ebc83c5d85d7b0e';
    expect(() => resolveVerifiedNotificationSource(device, undefined)).toThrow();
    expect(resolveVerifiedNotificationSource(device, undefined, 'aglit-miki-agent')).toMatchObject({
      deviceId: device,
      agentId: 'aglit-miki-agent',
      manager: { agentId: 'aglit-mike-agent' },
    });
    expect(resolveVerifiedNotificationSource(device, undefined, 'miki-lucas-agent')).toMatchObject({
      deviceId: device,
      agentId: 'miki-lucas-agent',
    });
  });
  it('rejects forged agent or mismatched workspace before deriving source preferences', () => {
    const device = '9ebc83c5d85d7b0e';
    expect(() =>
      resolveVerifiedNotificationSource(device, undefined, 'aglit-mike-agent')
    ).toThrow();
    expect(() => resolveVerifiedNotificationSource(device, undefined, 'unknown')).toThrow();
    expect(() =>
      resolveVerifiedNotificationSource(
        device,
        '847c4eeb65397d80721e250d5d8615e6',
        'aglit-miki-agent'
      )
    ).toThrow();
    expect(() =>
      resolveVerifiedNotificationSource('ecc0ab8810cb1ebf', undefined, 'aglit-miki-agent')
    ).toThrow();
    expect(
      resolveVerifiedNotificationSource(
        undefined,
        '5c380cb04542b8c3a1d56ae108cd7c7d',
        'aglit-miki-agent'
      )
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
