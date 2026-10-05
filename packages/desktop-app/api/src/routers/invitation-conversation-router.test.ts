import { generateKeyPairSync, createHash, sign, randomUUID } from 'node:crypto';
import { invitationConversationHandler } from './invitation-conversation-router';
jest.mock('@aglit-ai/types', () => ({ participantDisplayName: (email: string) => email }), {
  virtual: true,
});
jest.mock('../../../../public-api/src/worker/team-access-catalog', () => ({
  teamDefinition: (id: string) =>
    id === 'alpha' ? { teamId: id, companyId: 'tenant', managerName: 'Milly' } : undefined,
}));
jest.mock('../../../../public-api/src/worker/team-access-bootstrap', () => ({
  resolveInvitationConversationScope: () => ({
    companyId: 'tenant',
    teamId: 'alpha',
    recipientEmail: 'recipient@example.net',
    deviceId: 'local',
    agentId: 'milly',
    workspaceId: 'workspace',
  }),
}));
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const priorKey = process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY;
beforeAll(() => {
  process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY = publicKey
    .export({ type: 'spki', format: 'der' })
    .toString('base64');
});
afterAll(() => {
  if (priorKey === undefined) delete process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY;
  else process.env.AGLIT_REMOTE_WORKER_IDENTITY_PUBLIC_KEY = priorKey;
});
const body = () => ({
  companyId: 'tenant',
  teamId: 'alpha',
  recipientEmail: 'recipient@example.net',
  deviceId: 'local',
  agentId: 'milly',
  workspaceId: 'workspace',
  sessionId: randomUUID(),
  invitationId: randomUUID(),
  action: 'read',
  inviterEmail: 'member@example.net',
  inviterName: 'Member',
  welcome: 'Hi, my name is Milly.',
});
function signed(input: any) {
  const pathname = '/remote-access/api/invitation-conversations';
  const timestamp = String(Date.now());
  const nonce = randomUUID();
  const payload = [
    'version=v1',
    'method=POST',
    'path=' + pathname,
    'email=approver@example.net',
    'userId=',
    'authMode=email',
    'timestamp=' + timestamp,
    'nonce=' + nonce,
    'bodyHash=' + createHash('sha256').update(JSON.stringify(input)).digest('base64url'),
  ].join('\n');
  return {
    method: 'POST',
    originalUrl: pathname,
    url: pathname,
    path: pathname,
    body: input,
    remoteUser: { email: 'approver@example.net' },
    headers: {
      'x-aglit-worker-identity-version': 'v1',
      'x-aglit-worker-identity-algorithm': 'RSA-SHA256',
      'x-aglit-worker-identity-timestamp': timestamp,
      'x-aglit-worker-identity-nonce': nonce,
      'x-aglit-worker-identity-path': pathname,
      'x-aglit-worker-identity-signature': sign(
        'sha256',
        Buffer.from(payload),
        privateKey
      ).toString('base64'),
    },
  };
}
async function run(req: any, local = 'local') {
  const dependencies = jest.fn(
    () =>
      ({
        storage: {
          getFullFilePath: () => {
            throw new Error('Read attempted');
          },
        },
        tasks: {},
      }) as any
  );
  const response: any = {
    statusCode: 200,
    status: jest.fn(function (this: any, n: number) {
      this.statusCode = n;
      return this;
    }),
    json: jest.fn(function (this: any, value: any) {
      this.value = value;
      return this;
    }),
  };
  await invitationConversationHandler({ localDeviceId: () => local, dependencies })(req, response);
  return { response, dependencies };
}
it('rejects unsigned/forged approver claims and altered bodies before persistence', async () => {
  for (const req of [
    { ...signed(body()), headers: {} },
    { ...signed(body()), remoteUser: undefined },
    { ...signed(body()), remoteUser: { email: 'outsider@example.net' } },
    (() => {
      const r = signed(body());
      r.body.recipientEmail = 'other@example.net';
      return r;
    })(),
  ]) {
    const { response, dependencies } = await run(req);
    expect(response.statusCode).toBe(403);
    expect(dependencies).not.toHaveBeenCalled();
  }
});
it('rejects signed unknown inputs and tenant/device mismatches before persistence', async () => {
  for (const [input, status, local] of [
    [{ ...body(), role: 'admin' }, 400, 'local'],
    [{ ...body(), companyId: 'other' }, 403, 'local'],
    [body(), 403, 'other'],
  ] as const) {
    const { response, dependencies } = await run(signed(input), local);
    expect(response.statusCode).toBe(status);
    expect(dependencies).not.toHaveBeenCalled();
  }
});
it('only reaches persistence after valid authenticated body-bound signature and canonical scope', async () => {
  const { response, dependencies } = await run(signed(body()));
  expect(dependencies).toHaveBeenCalledTimes(1);
  expect(response.statusCode).toBe(503);
});
