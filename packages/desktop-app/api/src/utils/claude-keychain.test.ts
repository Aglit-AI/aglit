/// <reference types="jest" />

jest.mock('child_process', () => {
  const actual = jest.requireActual('child_process');
  return {
    ...actual,
    execFileSync: jest.fn(),
  };
});

import { execFileSync } from 'child_process';
import {
  findClaudeCredentialsInKeychain,
  getClaudeCredentialServiceCandidates,
  listClaudeCredentialHashedServiceNames,
} from './claude-keychain';

describe('claude-keychain', () => {
  const originalPlatform = process.platform;
  const execFileSyncMock = execFileSync as unknown as jest.Mock;

  afterEach(() => {
    jest.restoreAllMocks();
    execFileSyncMock.mockReset();
    Object.defineProperty(process, 'platform', { value: originalPlatform });
  });

  it('falls back to discovered hashed services when computed candidates miss', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });

    execFileSyncMock.mockImplementation((command: string, args: string[]) => {
      if (command !== 'security' || !Array.isArray(args)) {
        throw new Error('Unexpected command');
      }

      const action = String(args[0] ?? '');
      if (action === 'find-generic-password') {
        const serviceIndex = args.findIndex(value => value === '-s');
        const service = String(args[serviceIndex + 1] ?? '');
        if (service === 'Claude Code-credentials-deadbeef') {
          return JSON.stringify({
            claudeAiOauth: {
              accessToken: 'fallback-token',
              expiresAt: Date.now() + 60 * 60 * 1000,
            },
          });
        }
        throw new Error('Item not found');
      }
      if (action === 'list-keychains') {
        return '"/Users/test/Library/Keychains/login.keychain-db"\n';
      }
      if (action === 'dump-keychain') {
        return '"Claude Code-credentials-deadbeef"\n';
      }

      throw new Error(`Unexpected security action: ${action}`);
    });

    const match = findClaudeCredentialsInKeychain({
      username: 'tester',
      configDir: '/tmp/does-not-match-hash',
    });

    expect(match).toEqual({
      serviceName: 'Claude Code-credentials-deadbeef',
      credentialsJson: expect.stringContaining('fallback-token'),
    });
  });

  it('prefers hashed credentials over plain credentials when both are usable', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });

    const hashedService = 'Claude Code-credentials-deadbeef';
    const plainService = 'Claude Code-credentials';

    execFileSyncMock.mockImplementation((command: string, args: string[]) => {
      if (command !== 'security' || !Array.isArray(args)) {
        throw new Error('Unexpected command');
      }
      const action = String(args[0] ?? '');
      if (action === 'find-generic-password') {
        const serviceIndex = args.findIndex(value => value === '-s');
        const service = String(args[serviceIndex + 1] ?? '');
        if (service === hashedService) {
          return JSON.stringify({
            claudeAiOauth: {
              accessToken: 'hashed-token',
              expiresAt: Date.now() + 60 * 1000,
            },
          });
        }
        if (service === plainService) {
          return JSON.stringify({
            claudeAiOauth: {
              accessToken: 'plain-token',
              expiresAt: Date.now() + 10 * 60 * 1000,
            },
          });
        }
        throw new Error('Item not found');
      }
      if (action === 'list-keychains') {
        return '"/Users/test/Library/Keychains/login.keychain-db"\n';
      }
      if (action === 'dump-keychain') {
        return `"${hashedService}"\n`;
      }

      throw new Error(`Unexpected security action: ${action}`);
    });

    const match = findClaudeCredentialsInKeychain({
      username: 'tester',
      configDir: '/tmp/claude-config',
    });

    expect(match).toEqual({
      serviceName: hashedService,
      credentialsJson: expect.stringContaining('hashed-token'),
    });
  });

  it('still evaluates discovered hashed services when plain service exists', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });

    execFileSyncMock.mockImplementation((command: string, args: string[]) => {
      if (command !== 'security' || !Array.isArray(args)) {
        throw new Error('Unexpected command');
      }
      const action = String(args[0] ?? '');
      if (action === 'find-generic-password') {
        const serviceIndex = args.findIndex(value => value === '-s');
        const service = String(args[serviceIndex + 1] ?? '');
        if (service === 'Claude Code-credentials') {
          return JSON.stringify({
            claudeAiOauth: {
              accessToken: 'plain-token',
              expiresAt: Date.now() + 60 * 1000,
            },
          });
        }
        if (service === 'Claude Code -credentials-cbe5d239') {
          return JSON.stringify({
            claudeAiOauth: {
              accessToken: 'hashed-token',
              expiresAt: Date.now() + 10 * 60 * 1000,
            },
          });
        }
        throw new Error('Item not found');
      }
      if (action === 'list-keychains') {
        return '"/Users/test/Library/Keychains/login.keychain-db"\n';
      }
      if (action === 'dump-keychain') {
        return '"Claude Code -credentials-cbe5d239"\n';
      }

      throw new Error(`Unexpected security action: ${action}`);
    });

    const match = findClaudeCredentialsInKeychain({
      username: 'tester',
      configDir: '/tmp/does-not-match-hash',
    });

    expect(match).toEqual({
      serviceName: 'Claude Code -credentials-cbe5d239',
      credentialsJson: expect.stringContaining('hashed-token'),
    });
  });

  it('prefers config-matching hashed credential over discovered non-matching hashed credential when metadata ties', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });

    const configDir = '/tmp/claude-config';
    const matchingHashedService = getClaudeCredentialServiceCandidates(configDir).find(service =>
      /-credentials-[A-Fa-f0-9]{8}$/.test(service)
    );
    if (!matchingHashedService) {
      throw new Error('Expected at least one hashed service candidate');
    }
    const discoveredHashedService =
      matchingHashedService === 'Claude Code-credentials-deadbeef'
        ? 'Claude Code-credentials-cafebabe'
        : 'Claude Code-credentials-deadbeef';
    const tiedExpiry = Date.now() + 10 * 60 * 1000;

    execFileSyncMock.mockImplementation((command: string, args: string[]) => {
      if (command !== 'security' || !Array.isArray(args)) {
        throw new Error('Unexpected command');
      }
      const action = String(args[0] ?? '');
      if (action === 'find-generic-password') {
        const serviceIndex = args.findIndex(value => value === '-s');
        const service = String(args[serviceIndex + 1] ?? '');
        if (service === matchingHashedService || service === discoveredHashedService) {
          return JSON.stringify({
            claudeAiOauth: {
              accessToken:
                service === matchingHashedService ? 'matching-token' : 'discovered-token',
              expiresAt: tiedExpiry,
            },
          });
        }
        throw new Error('Item not found');
      }
      if (action === 'list-keychains') {
        return '"/Users/test/Library/Keychains/login.keychain-db"\n';
      }
      if (action === 'dump-keychain') {
        return `"${discoveredHashedService}"\n`;
      }

      throw new Error(`Unexpected security action: ${action}`);
    });

    const match = findClaudeCredentialsInKeychain({
      username: 'tester',
      configDir,
    });

    expect(match).toEqual({
      serviceName: matchingHashedService,
      credentialsJson: expect.stringContaining('matching-token'),
    });
  });

  it('falls back to service-only lookup when account-scoped lookup misses', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });

    execFileSyncMock.mockImplementation((command: string, args: string[]) => {
      if (command !== 'security' || !Array.isArray(args)) {
        throw new Error('Unexpected command');
      }
      const action = String(args[0] ?? '');
      if (action !== 'find-generic-password') {
        throw new Error(`Unexpected security action: ${action}`);
      }

      const hasAccount = args.includes('-a');
      const serviceIndex = args.findIndex(value => value === '-s');
      const service = String(args[serviceIndex + 1] ?? '');
      if (service !== 'Claude Code-credentials') {
        throw new Error('Item not found');
      }
      if (hasAccount) {
        throw new Error('Item not found');
      }
      return JSON.stringify({
        claudeAiOauth: {
          accessToken: 'service-only-token',
          expiresAt: Date.now() + 10 * 60 * 1000,
        },
      });
    });

    const match = findClaudeCredentialsInKeychain({
      username: 'tester',
      configDir: '/tmp/no-match',
    });

    expect(match).toEqual({
      serviceName: 'Claude Code-credentials',
      credentialsJson: expect.stringContaining('service-only-token'),
    });
  });

  it('lists hashed keychain services using explicit keychain search list', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' });

    execFileSyncMock.mockImplementation((command: string, args: string[]) => {
      if (command !== 'security' || !Array.isArray(args)) {
        throw new Error('Unexpected command');
      }

      const action = String(args[0] ?? '');
      if (action === 'list-keychains') {
        return [
          '    "/Users/test/Library/Keychains/login.keychain-db"',
          '    "/Library/Keychains/System.keychain"',
          '',
        ].join('\n');
      }
      if (action === 'dump-keychain') {
        expect(args.slice(1)).toEqual([
          '/Users/test/Library/Keychains/login.keychain-db',
          '/Library/Keychains/System.keychain',
        ]);
        return [
          '"Claude Code-credentials-abc123ef"',
          '"Claude Code-local-oauth-credentials-deadbeef"',
          '"Claude Code-credentials-abc123ef"',
        ].join('\n');
      }

      throw new Error(`Unexpected security action: ${action}`);
    });

    const services = listClaudeCredentialHashedServiceNames();

    expect(execFileSyncMock).toHaveBeenCalled();
    expect(services).toEqual([
      'Claude Code-credentials-abc123ef',
      'Claude Code-local-oauth-credentials-deadbeef',
    ]);
  });
});
