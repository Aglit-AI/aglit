/// <reference types="jest" />
/** @jest-environment node */

import 'reflect-metadata';

import { SystemSettingsService } from './system-settings-service';

const createService = (settings: Record<string, unknown>) =>
  new SystemSettingsService({
    get: jest.fn().mockResolvedValue(settings),
    put: jest.fn(),
  } as any);

describe('SystemSettingsService', () => {
  const originalManagedDevice = process.env.AGLIT_MANAGED_DEVICE;

  afterEach(() => {
    if (originalManagedDevice === undefined) {
      delete process.env.AGLIT_MANAGED_DEVICE;
    } else {
      process.env.AGLIT_MANAGED_DEVICE = originalManagedDevice;
    }
  });

  it('defaults managed devices persisted as approve-all back to intelligent approval', async () => {
    process.env.AGLIT_MANAGED_DEVICE = '1';

    const service = createService({ toolApprovalMode: 'all' });

    await expect(service.getToolApprovalMode()).resolves.toBe('intelligent');
  });

  it('preserves approve-all on unmanaged devices', async () => {
    delete process.env.AGLIT_MANAGED_DEVICE;

    const service = createService({ toolApprovalMode: 'all' });

    await expect(service.getToolApprovalMode()).resolves.toBe('all');
  });

  it('defaults biometric tool approval to disabled unless explicitly enabled', async () => {
    await expect(createService({}).isBiometricToolApprovalEnabled()).resolves.toBe(false);
    await expect(
      createService({ biometricToolApprovalEnabled: false }).isBiometricToolApprovalEnabled()
    ).resolves.toBe(false);
    await expect(
      createService({ biometricToolApprovalEnabled: true }).isBiometricToolApprovalEnabled()
    ).resolves.toBe(true);
  });
});
