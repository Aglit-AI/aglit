import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTeamWelcomeEmail } from './team-welcome-email';
import { applyTeamOperation, initialTeamPolicy } from './team-access-state';
import type { TeamDefinition } from './team-access-catalog';
import { sendApprovedTeamInvitation } from './team-access-worker';
import type { Context } from 'hono';

const team: TeamDefinition = {
  teamId: 'example', teamName: 'Example', companyId: 'company', workspaceId: 'workspace',
  workspaceName: 'Example', managerName: 'Manager', managerEmail: 'manager@example.com',
  deviceIds: ['device'], initialAdmins: ['admin@example.com'],
};

test('public invitation is manual, has no reply path, and uses a fixed application origin', () => {
  const email = buildTeamWelcomeEmail(team, { email: 'guest@example.com' }, 'production', 'no-reply@aglit.ai', false);
  assert.match(email.raw, /<no-reply@aglit.ai>/);
  assert.doesNotMatch(email.raw, /Reply-To:/i);
  assert.doesNotMatch(email.text + email.html, /mailto:|Reply to this email|Reply to:/i);
  assert.match(email.text, /https:\/\/console.aglit.ai\/invitations\/example/);
  assert.match(email.text, /Sign in with the invited email address/);
  const legacy = buildTeamWelcomeEmail(team, { email: 'guest@example.com' });
  assert.match(legacy.raw, /Reply-To: manager@example.com/);
});

test('pending invites grant no device access; only the invited identity can accept', () => {
  const policy = initialTeamPolicy(team);
  applyTeamOperation(policy, team, { action: 'invite', email: 'admin@example.com', value: 'guest@example.com' });
  assert.deepEqual(applyTeamOperation(policy, team, { action: 'authorize', email: 'guest@example.com', deviceId: 'device' }), { authorized: false });
  assert.throws(() => applyTeamOperation(policy, team, { action: 'accept', email: 'stranger@example.com' }));
  applyTeamOperation(policy, team, { action: 'accept', email: 'guest@example.com' });
  assert.deepEqual(applyTeamOperation(policy, team, { action: 'authorize', email: 'guest@example.com', deviceId: 'device' }), { authorized: true });
  applyTeamOperation(policy, team, { action: 'revoke', email: 'admin@example.com', value: 'guest@example.com' });
  assert.deepEqual(applyTeamOperation(policy, team, { action: 'authorize', email: 'guest@example.com', deviceId: 'device' }), { authorized: false });
});

test('missing public sender fails closed without contacting the employee device', async () => {
  const operations: Record<string, unknown>[] = [];
  const env = { TEAM_ACCESS_STATE: {
    idFromName: (name: string) => name,
    get: () => ({ fetch: async (_url: string, init: RequestInit) => {
      const { operation } = JSON.parse(String(init.body));
      operations.push(operation);
      return Response.json(operation.action === 'claim_delivery'
        ? { claimed: true, member: { email: 'guest@example.com' } } : {});
    } }),
  } };
  const result = await sendApprovedTeamInvitation({ env } as unknown as Context, team, 'admin@example.com', 'guest@example.com');
  assert.equal(result, 'failed');
  assert.deepEqual(operations.map(op => op.action), ['claim_delivery', 'finish_delivery']);
  assert.match(String(operations[1].error), /Public invitation sender is not configured/);
});

test('configured public sender sends without a manager mailbox or device runtime', async () => {
  const { generateKeyPairSync } = await import('node:crypto');
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const operations: Record<string, unknown>[] = [];
  const env = {
    GOOGLE_GMAIL_SEND_FROM_EMAIL: 'no-reply@aglit.ai',
    GOOGLE_GMAIL_SEND_DELEGATED_USER_EMAIL: 'mailer@aglit.ai',
    GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_CLIENT_EMAIL: 'service@example.com',
    GOOGLE_GMAIL_SEND_SERVICE_ACCOUNT_PRIVATE_KEY: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    TEAM_ACCESS_STATE: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async (_url: string, init: RequestInit) => {
        const { operation } = JSON.parse(String(init.body));
        operations.push(operation);
        return Response.json(operation.action === 'claim_delivery'
          ? { claimed: true, member: { email: 'guest@example.com' } } : {});
      } }),
    },
  };
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push(url);
    if (url === 'https://oauth2.googleapis.com/token') return Response.json({ access_token: 'fixture' });
    if (url.includes('/settings/sendAs/')) return Response.json({ sendAsEmail: 'no-reply@aglit.ai', verificationStatus: 'accepted' });
    assert.equal(url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    const raw = Buffer.from(JSON.parse(String(init?.body)).raw, 'base64url').toString();
    assert.match(raw, /<no-reply@aglit.ai>/);
    assert.doesNotMatch(raw, /Reply-To:/);
    return Response.json({ id: 'sent' });
  };
  try {
    assert.equal(await sendApprovedTeamInvitation({ env } as unknown as Context, team, 'admin@example.com', 'guest@example.com'), 'sent');
    assert.equal(requests.length, 3);
    assert.equal(operations.at(-1)?.delivery, 'sent');
  } finally { globalThis.fetch = originalFetch; }
});
