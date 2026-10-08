import { expect, it, jest } from '@jest/globals';
import {
  readMobileReopenTarget,
  resolveMobileLaunchTarget,
  serializeMobileReopenTarget,
} from './mobileReopenTarget';

const target = {
  deviceId: 'iris',
  sessionId: 'existing-chat',
  agentId: 'root-agent',
  title: 'Chat',
  surface: 'chat' as const,
};
it('restores only the same account and exact employee chat', () => {
  const saved = serializeMobileReopenTarget(target, 'User@Example.com', 100);
  expect(readMobileReopenTarget(saved, 'user@example.com', 200)).toEqual(target);
  expect(readMobileReopenTarget(saved, 'another@example.com', 200)).toBeNull();
  expect(readMobileReopenTarget(saved, null, 200)).toBeNull();
});
it('ignores legacy, expired, malformed and future hints', () => {
  expect(readMobileReopenTarget(JSON.stringify(target), 'user@example.com', 200)).toBeNull();
  expect(readMobileReopenTarget('{', 'user@example.com', 200)).toBeNull();
  const saved = serializeMobileReopenTarget(target, 'user@example.com', 100);
  expect(readMobileReopenTarget(saved, 'user@example.com', 99)).toBeNull();
  expect(readMobileReopenTarget(saved, 'user@example.com', 100 + 8 * 86400000)).toBeNull();
});
it('never restores a new-chat or transient stream target as an old chat', () => {
  expect(
    serializeMobileReopenTarget({ ...target, sessionId: undefined }, 'user@example.com')
  ).toBeNull();
  expect(
    serializeMobileReopenTarget({ ...target, sessionId: 'stream-only-123' }, 'user@example.com')
  ).toBeNull();
});

it('gives explicit links priority without waiting for saved state or login restore', async () => {
  const readSaved = jest.fn(async () => null);
  expect(
    await resolveMobileLaunchTarget({
      initialUrl: 'explicit',
      parseUrl: () => target,
      canRestore: false,
      email: null,
      readSaved,
    })
  ).toEqual(target);
  expect(readSaved).not.toHaveBeenCalled();
});
it('waits for validated public auth before selecting a saved chat', async () => {
  const readSaved = jest.fn(async () => serializeMobileReopenTarget(target, 'user@example.com'));
  const options = {
    initialUrl: null,
    parseUrl: () => null,
    canRestore: false,
    email: 'user@example.com',
    readSaved,
  };
  expect(await resolveMobileLaunchTarget(options)).toBeNull();
  expect(readSaved).not.toHaveBeenCalled();
  expect(await resolveMobileLaunchTarget({ ...options, canRestore: true })).toEqual(target);
  expect(readSaved).toHaveBeenCalledTimes(1);
});
