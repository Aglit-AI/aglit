import fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { afterEach, describe, expect, it } from '@jest/globals';
import { container } from 'tsyringe';
import { getManagedWorkspaceDeviceAssignments } from '../../../../workspace/workspace-service';

import { PasswordsTool } from './passwords-tool';
import { resolveWorkspaceScope } from './workspace-scope';

jest.mock('../../../../workspace/workspace-service', () => ({
  getManagedWorkspaceDeviceAssignments: jest.fn(),
}));
jest.mock('./workspace-scope', () => ({
  resolveWorkspaceScope: jest.fn(async () => ({
    workspaceId: 'workspace',
    workspaceIdSource: 'session',
  })),
}));
jest.mock('../../../../../../../../public-api/src/worker/registered-device-catalog.json', () => ({
  devices: [
    {
      descriptor: {
        deviceId: 'demo-device',
        displayName: 'Demo VM',
        kind: 'laptop',
        platform: 'mac',
        capabilities: ['screen_view'],
      },
      workspaceIds: ['workspace'],
    },
    {
      descriptor: {
        deviceId: 'aglit-device',
        displayName: 'Agle',
        kind: 'laptop',
        platform: 'mac',
        capabilities: ['screen_view'],
      },
      workspaceIds: ['workspace'],
    },
    {
      descriptor: {
        deviceId: 'phone-target',
        displayName: 'Target iPhone',
        kind: 'phone',
        platform: 'ios',
        capabilities: ['screen_view'],
      },
      workspaceIds: ['workspace'],
    },
    {
      descriptor: {
        deviceId: 'phone-other',
        displayName: 'Other iPhone',
        kind: 'phone',
        platform: 'ios',
        capabilities: ['screen_view'],
      },
      workspaceIds: ['workspace'],
    },
  ],
  runtimeRegistrations: [
    {
      deviceId: 'phone-target',
      availability: 'online',
      connection: {
        transport: 'ios_bridge',
        hostDeviceId: 'aglit-device',
        udid: 'target-udid',
        bridgeUrl: 'http://private/',
      },
    },
    {
      deviceId: 'phone-other',
      availability: 'online',
      connection: {
        transport: 'ios_bridge',
        hostDeviceId: 'aglit-device',
        udid: 'other-udid',
        bridgeUrl: 'http://private/',
      },
    },
  ],
}));

const ORIGINAL_ENV = { ...process.env };
const iosContext = { agentId: 'aglit-agent', sessionId: 'session' } as any;
const assignedDevices = (additionalDeviceIds: string[]) => {
  (getManagedWorkspaceDeviceAssignments as jest.Mock).mockResolvedValue([
    {
      employeeId: 'employee',
      agentId: 'aglit-agent',
      primaryLaptopDeviceId: 'aglit-device',
      additionalDeviceIds,
    },
    {
      employeeId: 'unrelated',
      agentId: 'iris-agent',
      primaryLaptopDeviceId: 'unregistered-device',
      additionalDeviceIds: [],
    },
  ]);
};

describe('PasswordsTool', () => {
  const systemFixture = (deviceId = 'aglit-device', payloadDeviceId = deviceId) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-system-credential-'));
    const file = path.join(root, deviceId, 'accounts.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      JSON.stringify({
        deviceId: payloadDeviceId,
        accounts: [
          {
            username: os.userInfo().username,
            providers: { system: { password: 'synthetic-system-value' } },
          },
        ],
      })
    );
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = deviceId;
    process.env.AGLIT_MANAGED_DEVICE_ACCOUNT_ROOT = root;
    (resolveWorkspaceScope as jest.Mock).mockResolvedValue({
      workspaceId: 'workspace',
      workspaceIdSource: 'session',
    });
    assignedDevices([]);
    return { root, file };
  };

  it.each(['aglit-device', 'demo-device'])(
    'returns only the configured local system credential on %s with audited metadata',
    async deviceId => {
      const fixture = systemFixture(deviceId);
      (getManagedWorkspaceDeviceAssignments as jest.Mock).mockResolvedValue([
        { agentId: iosContext.agentId, primaryLaptopDeviceId: deviceId, additionalDeviceIds: [] },
      ]);
      try {
        const result = await new PasswordsTool().execute(
          {
            action: 'get',
            website: 'system',
            x_aglit_ai_tool_reason: 'Reading local credential',
            x_aglit_ai_risk_score: 60,
          },
          iosContext
        );
        expect((result._meta as any).result).toMatchObject({
          success: true,
          username: os.userInfo().username,
          password: 'synthetic-system-value',
          source: `managed-device-system:${deviceId}`,
        });
        expect((result._meta as any).sensitive).toBe(true);
      } finally {
        fs.rmSync(fixture.root, { recursive: true, force: true });
      }
    }
  );

  it.each(['other-user', 'aglit-device'])(
    'denies a caller-selected system account or device %s',
    async username => {
      const fixture = systemFixture();
      try {
        const result = await new PasswordsTool().execute(
          { website: 'system', username },
          iosContext
        );
        expect((result._meta as any).result.success).toBe(false);
      } finally {
        fs.rmSync(fixture.root, { recursive: true, force: true });
      }
    }
  );

  it('denies a mirrored credential file from another device', async () => {
    const fixture = systemFixture('aglit-device', 'demo-device');
    try {
      const result = await new PasswordsTool().execute({ website: 'system' }, iosContext);
      expect((result._meta as any).result.success).toBe(false);
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it('denies system lookup without persisted workspace or employee ownership', async () => {
    const fixture = systemFixture();
    try {
      for (const context of [undefined, { agentId: 'iris-agent', sessionId: 'session' }]) {
        const result = await new PasswordsTool().execute({ website: 'system' }, context as any);
        expect((result._meta as any).result.success).toBe(false);
      }
      (resolveWorkspaceScope as jest.Mock).mockResolvedValue({
        workspaceId: 'workspace',
        workspaceIdSource: 'default',
      });
      const result = await new PasswordsTool().execute({ website: 'system' }, iosContext);
      expect((result._meta as any).result.success).toBe(false);
    } finally {
      fs.rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it('rejects unknown credential inputs before lookup', async () => {
    (getManagedWorkspaceDeviceAssignments as jest.Mock).mockClear();
    const result = await new PasswordsTool().execute(
      { website: 'system', device_id: 'demo-device', x_aglit_ai_risk_score: 60 },
      iosContext
    );
    expect(result.isError).toBe(true);
    expect(getManagedWorkspaceDeviceAssignments).not.toHaveBeenCalled();
  });

  it('accepts audit metadata on a configured credential lookup', async () => {
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'missing-device';
    process.env.AGLIT_MANAGED_DEVICE_ACCOUNT_ROOT = path.join(os.tmpdir(), 'missing-root');
    process.env.AGLIT_E2E_GOOGLE_EMAIL = 'developer@example.test';
    process.env.AGLIT_E2E_GOOGLE_PASSWORD = 'synthetic-password';
    const result = await new PasswordsTool().execute({
      action: 'get',
      website: 'google',
      username: 'developer@example.test',
      x_aglit_ai_tool_reason: 'Check development credential',
      x_aglit_ai_risk_score: 80,
      x_aglit_ai_approval_request: 'Check the configured development account',
    });
    expect(result.isError).toBe(false);
    expect((result._meta as any).result).toMatchObject({
      success: true,
      username: 'developer@example.test',
      source: 'environment',
    });
  });

  it('rejects unknown inputs before reading account files', async () => {
    const read = jest.spyOn(fs, 'readFileSync');
    const result = await new PasswordsTool().execute({
      action: 'get',
      website: 'google',
      username: 'developer@example.test',
      target_device_id: 'other-device',
      x_aglit_ai_risk_score: 80,
    });
    expect(result.isError).toBe(true);
    expect(read).not.toHaveBeenCalled();
  });

  afterEach(() => {
    (resolveWorkspaceScope as jest.Mock).mockResolvedValue({
      workspaceId: 'workspace',
      workspaceIdSource: 'session',
    });
    process.env = { ...ORIGINAL_ENV };
    jest.restoreAllMocks();
  });

  it('returns managed-device credentials for google aliases', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-passwords-tool-'));
    const deviceId = 'test-device';
    const accountsDir = path.join(root, deviceId);
    fs.mkdirSync(accountsDir, { recursive: true });
    fs.writeFileSync(
      path.join(accountsDir, 'accounts.json'),
      JSON.stringify({
        version: 1,
        deviceId,
        accounts: {
          'allen@aglit.ai': {
            email: 'allen@aglit.ai',
            providers: {
              google: {
                email: 'allen@aglit.ai',
                password: 'managed-password',
              },
            },
          },
        },
      })
    );

    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = deviceId;
    process.env.AGLIT_MANAGED_DEVICE_ACCOUNT_ROOT = root;

    const result = await new PasswordsTool().execute({
      website: 'accounts.google.com',
      username: 'allen@aglit.ai',
    });

    expect(result.isError).toBe(false);
    expect((result._meta as any).result).toMatchObject({
      success: true,
      website: 'google',
      username: 'allen@aglit.ai',
      password: 'managed-password',
    });
  });

  it('falls back to environment credentials', async () => {
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'missing-device';
    process.env.AGLIT_MANAGED_DEVICE_ACCOUNT_ROOT = path.join(os.tmpdir(), 'missing-root');
    process.env.AGLIT_E2E_GOOGLE_EMAIL = 'allen@aglit.ai';
    process.env.AGLIT_E2E_GOOGLE_PASSWORD = 'env-password';

    const result = await new PasswordsTool().execute({
      website: 'gmail',
      username: 'allen@aglit.ai',
    });

    expect(result.isError).toBe(false);
    expect((result._meta as any).result).toMatchObject({
      success: true,
      website: 'google',
      username: 'allen@aglit.ai',
      password: 'env-password',
      source: 'environment',
    });
  });

  it('does not infer account ownership from a password-only environment setting', async () => {
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'missing-device';
    process.env.AGLIT_MANAGED_DEVICE_ACCOUNT_ROOT = path.join(os.tmpdir(), 'missing-root');
    delete process.env.AGLIT_E2E_GOOGLE_EMAIL;
    delete process.env.GOOGLE_EMAIL;
    delete process.env.GOOGLE_PASSWORD;
    process.env.AGLIT_E2E_GOOGLE_PASSWORD = 'synthetic-password';

    const result = await new PasswordsTool().execute({
      website: 'google',
      username: 'unassigned@example.test',
    });

    expect((result._meta as any).result).toMatchObject({
      success: false,
      reason: 'credential_not_configured',
    });
  });

  it('only reads the requested account on the current managed device', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-passwords-scope-'));
    for (const [deviceId, username] of [
      ['assigned-device', 'assigned@example.test'],
      ['other-device', 'other@example.test'],
    ]) {
      const accountsDir = path.join(root, deviceId);
      fs.mkdirSync(accountsDir, { recursive: true });
      fs.writeFileSync(
        path.join(accountsDir, 'accounts.json'),
        JSON.stringify({
          deviceId,
          accounts: {
            [username]: {
              email: username,
              providers: { google: { password: 'synthetic-password' } },
            },
          },
        })
      );
    }
    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'assigned-device';
    process.env.AGLIT_MANAGED_DEVICE_ACCOUNT_ROOT = root;
    delete process.env.AGLIT_E2E_GOOGLE_EMAIL;
    delete process.env.GOOGLE_EMAIL;
    delete process.env.AGLIT_E2E_GOOGLE_PASSWORD;
    delete process.env.GOOGLE_PASSWORD;

    const assigned = await new PasswordsTool().execute({
      website: 'google',
      username: 'assigned@example.test',
    });
    const other = await new PasswordsTool().execute({
      website: 'google',
      username: 'other@example.test',
    });

    expect((assigned._meta as any).result).toMatchObject({ success: true });
    expect((other._meta as any).result).toMatchObject({
      success: false,
      reason: 'credential_not_configured',
    });
  });

  it('returns credentials from an explicit managed accounts file', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-passwords-tool-file-'));
    const accountsPath = path.join(root, 'accounts.json');
    fs.writeFileSync(
      accountsPath,
      JSON.stringify({
        version: 1,
        accounts: {
          'allen@aglit.ai': {
            email: 'allen@aglit.ai',
            providers: {
              google: {
                email: 'allen@aglit.ai',
                password: 'file-password',
              },
            },
          },
        },
      })
    );

    process.env.AGLIT_MANAGED_DEVICE_ACCOUNTS_FILE = accountsPath;

    const result = await new PasswordsTool().execute({
      website: 'docs.google.com',
      username: 'allen@aglit.ai',
    });

    expect(result.isError).toBe(false);
    expect((result._meta as any).result).toMatchObject({
      success: true,
      website: 'google',
      username: 'allen@aglit.ai',
      password: 'file-password',
    });
  });

  it('discovers the single runtime managed account file when device id env is missing', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-passwords-tool-runtime-'));
    const deviceId = 'runtime-device';
    const accountsDir = path.join(root, 'managed-accounts', deviceId);
    fs.mkdirSync(accountsDir, { recursive: true });
    fs.writeFileSync(
      path.join(accountsDir, 'accounts.json'),
      JSON.stringify({
        version: 1,
        deviceId,
        accounts: {
          'allen@aglit.ai': {
            email: 'allen@aglit.ai',
            providers: {
              google: {
                email: 'allen@aglit.ai',
                password: 'runtime-password',
              },
            },
          },
        },
      })
    );

    delete process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID;
    delete process.env.AGLIT_MANAGED_DEVICE_ID;
    process.env.AGLIT_USER_DATA_PATH = root;

    const result = await new PasswordsTool().execute({
      website: 'sheets.google.com',
      username: 'allen@aglit.ai',
    });

    expect(result.isError).toBe(false);
    expect((result._meta as any).result).toMatchObject({
      success: true,
      website: 'google',
      username: 'allen@aglit.ai',
      password: 'runtime-password',
      source: `managed-device-account:${deviceId}`,
    });
  });

  it('returns the managed iPhone passcode when website is omitted', async () => {
    const storage = jest.spyOn(container, 'resolve').mockReturnValue({} as any);
    assignedDevices(['phone-target']);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-passwords-tool-iphone-'));
    const registryPath = path.join(root, 'managed-device-registry.json');
    fs.writeFileSync(
      registryPath,
      JSON.stringify([
        {
          deviceId: 'aglit-device',
          deviceName: 'Agle',
          platform: 'mac',
          iosDevices: [
            {
              name: 'iPhone',
              udid: 'target-udid',
              bundleId: 'ai.aglit.mobile',
              passcode: 'device-passcode',
            },
          ],
        },
      ])
    );

    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'aglit-device';
    process.env.AGLIT_MANAGED_DEVICE_REGISTRY_FILE = registryPath;

    const result = await new PasswordsTool().execute({}, iosContext);
    assignedDevices([]);
    const unassigned = await new PasswordsTool().execute({}, iosContext);
    storage.mockRestore();

    expect(result.isError).toBe(false);
    expect(result._meta as any).toMatchObject({ sensitive: true });
    expect((result._meta as any).result).toMatchObject({
      success: true,
      website: 'iphone',
      username: 'Target iPhone',
      password: 'device-passcode',
      source: 'registered-device:phone-target',
    });
    expect((unassigned._meta as any).result).toMatchObject({
      success: false,
      reason: 'credential_not_configured',
    });
  });

  it('matches a managed iPhone passcode by UDID when website is omitted', async () => {
    const storage = jest.spyOn(container, 'resolve').mockReturnValue({} as any);
    assignedDevices(['phone-target', 'phone-other']);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-passwords-tool-iphone-udid-'));
    const registryPath = path.join(root, 'managed-device-registry.json');
    fs.writeFileSync(
      registryPath,
      JSON.stringify([
        {
          deviceId: 'aglit-device',
          deviceName: 'Agle',
          platform: 'mac',
          iosDevices: [
            {
              name: 'Other iPhone',
              udid: 'other-udid',
              passcode: 'other-passcode',
            },
            {
              name: 'Target iPhone',
              udid: 'target-udid',
              passcode: 'target-passcode',
            },
          ],
        },
      ])
    );

    process.env.AGLIT_REMOTE_ACCESS_DEVICE_ID = 'aglit-device';
    process.env.AGLIT_MANAGED_DEVICE_REGISTRY_FILE = registryPath;

    const result = await new PasswordsTool().execute({ username: 'target-udid' }, iosContext);
    storage.mockRestore();

    expect(result.isError).toBe(false);
    expect((result._meta as any).result).toMatchObject({
      success: true,
      website: 'iphone',
      username: 'Target iPhone',
      password: 'target-passcode',
    });
  });
});
