import { describe, expect, it, jest } from '@jest/globals';

import { TEAM_ACCESS_CATALOG } from '../team-access-catalog';
import { type TeamAccessEnv, applyTeamOperation, initialTeamPolicy } from '../team-access-state';
import {
  acceptedTeamNotificationRecipient,
  notificationMembershipKey,
} from '../team-notification-recipient-policy';
import { createInMemoryKV } from './helpers/in-memory-kv';

describe('accepted team notification recipients', () => {
  it('requires stored acceptance and stops sending immediately after revocation', async () => {
    const deviceId = '9ebc83c5d85d7b0e';
    const source = { deviceId, agentId: 'aglit-miki-agent' };
    const email = 'invited@example.com';
    const policies = new Map<string, ReturnType<typeof initialTeamPolicy>>();
    const fetch = jest.fn(async (_url: string, init: RequestInit) => {
      const { team, operation } = JSON.parse(String(init.body));
      let policy = policies.get(team.teamId);
      if (!policy) {
        policy = initialTeamPolicy(team);
        policies.set(team.teamId, policy);
      }
      return Response.json(applyTeamOperation(policy, team, operation));
    });
    const kv = createInMemoryKV();
    const env = {
      USER_REGISTRY: kv,
      TEAM_ACCESS_STATE: { idFromName: (name: string) => name, get: () => ({ fetch }) },
    } as unknown as TeamAccessEnv;
    expect(await acceptedTeamNotificationRecipient(env, source, email)).toBe(false);
    const team = TEAM_ACCESS_CATALOG.find(t => policies.has(t.teamId))!;
    const policy = policies.get(team.teamId)!;
    applyTeamOperation(policy, team, {
      action: 'invite',
      email: team.initialAdmins[0],
      value: email,
    });
    expect(await acceptedTeamNotificationRecipient(env, source, email)).toBe(false);
    applyTeamOperation(policy, team, { action: 'accept', email });
    expect(await acceptedTeamNotificationRecipient(env, source, email)).toBe(true);
    const key = notificationMembershipKey(team, email);
    expect(await kv.get(key, 'json')).toMatchObject({
      status: 'accepted',
      email,
      teamId: team.teamId,
    });
    const put = jest.spyOn(kv, 'put');
    expect(await acceptedTeamNotificationRecipient(env, source, email)).toBe(true);
    expect(put).not.toHaveBeenCalled();
    applyTeamOperation(policy, team, {
      action: 'revoke',
      email: team.initialAdmins[0],
      value: email,
    });
    expect(await acceptedTeamNotificationRecipient(env, source, email)).toBe(false);
    expect(await kv.get(key)).toBeNull();
    // A stale accepted KV value cannot resurrect a revoked membership.
    await kv.put(
      key,
      JSON.stringify({ status: 'accepted', email, companyId: team.companyId, teamId: team.teamId })
    );
    expect(await acceptedTeamNotificationRecipient(env, source, email)).toBe(false);
  });
  it('does not treat a legacy email pattern as accepted membership', () => {
    const team = TEAM_ACCESS_CATALOG[0];
    const policy = initialTeamPolicy(team);
    policy.patterns = [
      { id: 'legacy', pattern: '*@legacy.example', grandfathered: true, deviceIds: team.deviceIds },
    ];
    expect(
      applyTeamOperation(policy, team, {
        action: 'authorize_notification',
        email: 'person@legacy.example',
        deviceId: team.deviceIds[0],
      })
    ).toEqual({ authorized: false });
  });
  it('fails closed when acceptance storage is unavailable', async () => {
    await expect(
      acceptedTeamNotificationRecipient(
        {},
        { deviceId: '9ebc83c5d85d7b0e', agentId: 'aglit-miki-agent' },
        'person@example.com'
      )
    ).rejects.toThrow('storage unavailable');
  });
});
