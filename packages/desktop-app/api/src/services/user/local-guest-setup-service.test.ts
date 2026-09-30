/// <reference types="jest" />
/** @jest-environment node */

import type { FileStorageManager } from '../core/file-storage-manager';
import {
  parseLocalGuestSetup,
  readLocalGuestSetup,
  requireLocalGuestPrincipal,
  saveLocalGuestSetup,
} from './local-guest-setup-service';

const setup = {
  executionTarget: 'vm',
  vmId: 'customer-mac',
  employeeName: 'Employee One',
  ownerEmail: 'OWNER@example.com',
  invitedEmails: ['helper@example.com'],
  provider: 'claude',
  model: 'sonnet',
  systemPrompt: 'Help with local tasks',
  skillIds: ['calendar'],
  requestedSharedFolders: ['/Users/owner/Documents'],
};

describe('owner-scoped local guest setup intent', () => {
  it('rejects missing principal identifiers before storage access', () => {
    expect(() => requireLocalGuestPrincipal(undefined, 'owner@example.com')).toThrow(
      'Authentication required'
    );
    expect(() => requireLocalGuestPrincipal('owner-id', undefined)).toThrow(
      'Authentication required'
    );
    expect(requireLocalGuestPrincipal('owner-id', 'owner@example.com')).toEqual({
      userId: 'owner-id',
      userEmail: 'owner@example.com',
    });
  });
  it('derives owner identity, rejects grants and forged owner fields before storage', () => {
    expect(parseLocalGuestSetup(setup, 'owner@example.com')).toMatchObject({
      ownerEmail: 'owner@example.com',
      remotePublishingEnabled: false,
    });
    expect(() =>
      parseLocalGuestSetup({ ...setup, ownerEmail: 'attacker@example.com' }, 'owner@example.com')
    ).toThrow('Owner email');
    expect(() =>
      parseLocalGuestSetup({ ...setup, credentialGrants: ['vault-secret'] }, 'owner@example.com')
    ).toThrow('Unsupported');
    expect(() =>
      parseLocalGuestSetup({ ...setup, remotePublishingEnabled: true }, 'owner@example.com')
    ).toThrow('Unsupported');
  });

  it('accepts on-device setup without VM lifecycle or remote publishing', () => {
    const { vmId, ...onDeviceSetup } = setup;
    expect(
      parseLocalGuestSetup({ ...onDeviceSetup, executionTarget: 'host' }, 'owner@example.com')
    ).toMatchObject({ executionTarget: 'host', employeeName: setup.employeeName, remotePublishingEnabled: false });
    expect(() => parseLocalGuestSetup({ ...setup, executionTarget: 'host' }, 'owner@example.com'))
      .toThrow('cannot select a VM');
    expect(() => parseLocalGuestSetup({ ...onDeviceSetup, executionTarget: 'none' }, 'owner@example.com'))
      .toThrow('Invalid execution target');
  });

  it('persists for one authenticated owner and denies a different principal', async () => {
    let record: unknown = null;
    const storage = {
      get: jest.fn(async () => record),
      put: jest.fn(async (_database, _key, value) => {
        record = value;
      }),
    } as unknown as FileStorageManager;
    await expect(readLocalGuestSetup(storage, 'owner-id')).resolves.toBeNull();
    await expect(
      saveLocalGuestSetup(storage, 'owner-id', 'owner@example.com', setup)
    ).resolves.toMatchObject({ employeeName: 'Employee One' });
    await expect(readLocalGuestSetup(storage, 'owner-id')).resolves.toMatchObject({
      ownerEmail: 'owner@example.com',
    });
    await expect(readLocalGuestSetup(storage, 'other-id')).rejects.toMatchObject({ status: 403 });
    await expect(
      saveLocalGuestSetup(storage, 'other-id', 'other@example.com', {
        ...setup,
        ownerEmail: 'other@example.com',
      })
    ).rejects.toMatchObject({ status: 403 });
    expect(storage.put).toHaveBeenCalledTimes(1);
  });
});
