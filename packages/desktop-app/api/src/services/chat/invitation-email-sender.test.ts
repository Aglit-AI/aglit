import { sendInvitationEmail } from './invitation-email-sender';
import { buildTeamWelcomeEmail } from '../../../../../public-api/src/worker/team-welcome-email';
jest.mock('../../routers/user-oauth-router', () => ({ UserOAuthRouter: {} }));
const team = {
  teamId: 'mike',
  teamName: 'Squad',
  companyId: 'tenant',
  managerName: 'Mike',
  managerEmail: 'mike@aglit.ai',
  managerMailboxEmail: 'allen@aglit.ai',
  deviceIds: ['local'],
  initialAdmins: [],
  initialPatterns: [],
};
jest.mock('../../../../../public-api/src/worker/team-access-catalog', () => ({
  teamDefinition: () => team,
}));
const input = () => ({
  action: 'deliver' as const,
  companyId: 'tenant',
  teamId: 'mike',
  deviceId: 'local',
  agentId: 'mike',
  workspaceId: 'workspace',
  sessionId: 'session',
  invitationId: 'invite',
  deliveryAttempt: 'attempt',
  environment: 'development' as const,
  recipientEmail: 'allen+test@aglit.ai',
  inviterEmail: 'allen@aglit.ai',
  inviterName: 'Allen',
  welcome: buildTeamWelcomeEmail(
    team,
    {
      email: 'allen+test@aglit.ai',
      invitedBy: 'allen@aglit.ai',
      inviterName: 'Allen',
    },
    'development'
  ).text,
});
const response = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
it('uses only the assigned mailbox and accepted group alias with the original invitation template', async () => {
  const network = jest
    .fn()
    .mockResolvedValueOnce(
      response({ sendAs: [{ sendAsEmail: 'mike@aglit.ai', verificationStatus: 'accepted' }] })
    )
    .mockResolvedValueOnce(response({ id: 'gmail-message' }));
  const result = await sendInvitationEmail(input(), {} as any, {
    tokens: async () => [
      { email: 'allen@aglit.ai', accessToken: 'wrong-test-token' },
      { email: team.managerMailboxEmail, accessToken: 'assigned-test-token' },
    ],
    fetch: network,
  });
  expect(result).toMatchObject({
    delivery: 'sent',
    fromEmail: 'mike@aglit.ai',
    replyToEmail: 'mike@aglit.ai',
    messageId: 'gmail-message',
  });
  expect(network.mock.calls[0][1].headers.Authorization).toBe('Bearer assigned-test-token');
  const raw = Buffer.from(JSON.parse(network.mock.calls[1][1].body).raw, 'base64url').toString();
  expect(raw).toContain('<mike@aglit.ai>');
  expect(raw).toContain('Reply-To: mike@aglit.ai');
  expect(raw).toContain('To: allen+test@aglit.ai');
  const htmlBase64 = raw
    .split('Content-Type: text/html; charset=UTF-8')[1]
    .split('\r\n\r\n')[1]
    .split('\r\n')[0];
  const html = Buffer.from(htmlBase64, 'base64').toString();
  expect(html).toContain('Accept invitation');
  expect(html).toContain('https://console.aglit.app/?team_invite=mike');
});
it('never falls back to another account or unverified alias', async () => {
  for (const [mailbox, aliases] of [
    ['allen@aglit.ai', [{ sendAsEmail: 'mike@aglit.ai', verificationStatus: 'accepted' }]],
    [team.managerMailboxEmail, [{ sendAsEmail: 'mike@aglit.ai', verificationStatus: 'pending' }]],
    [team.managerMailboxEmail, [{ sendAsEmail: 'other@aglit.ai', verificationStatus: 'accepted' }]],
  ] as const) {
    const network = jest.fn().mockResolvedValue(response({ sendAs: aliases }));
    expect(
      (
        await sendInvitationEmail(input(), {} as any, {
          tokens: async () => [{ email: mailbox, accessToken: 'test-token' }],
          fetch: network,
        })
      ).delivery
    ).toBe('failed');
    expect(network.mock.calls.every(call => !call[0].endsWith('/messages/send'))).toBe(true);
  }
});
it('classifies lost and server-failed sends as uncertain while alias check failures are safe', async () => {
  for (const sendResponse of [new Error('lost'), response({}, 503)]) {
    const network = jest
      .fn()
      .mockResolvedValueOnce(
        response({ sendAs: [{ sendAsEmail: 'mike@aglit.ai', verificationStatus: 'accepted' }] })
      );
    if (sendResponse instanceof Error) network.mockRejectedValueOnce(sendResponse);
    else network.mockResolvedValueOnce(sendResponse);
    const deps = {
      tokens: async () => [{ email: team.managerMailboxEmail, accessToken: 'test-token' }],
      fetch: network,
    };
    expect((await sendInvitationEmail(input(), {} as any, deps)).delivery).toBe('uncertain');
  }
  const network = jest.fn().mockRejectedValue(new Error('offline'));
  expect(
    (
      await sendInvitationEmail(input(), {} as any, {
        tokens: async () => [{ email: team.managerMailboxEmail, accessToken: 'test-token' }],
        fetch: network,
      })
    ).delivery
  ).toBe('failed');
  expect(network).toHaveBeenCalledTimes(1);
});
