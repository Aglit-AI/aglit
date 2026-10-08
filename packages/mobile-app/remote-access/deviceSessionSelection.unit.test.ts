import { expect, it } from '@jest/globals';
import { pickPreferredRemoteDesktopDeviceId, type RemoteDesktopDevice } from './deviceSessionSelection';

const ic: RemoteDesktopDevice = { deviceId: 'ic', deviceName: 'IC', isHealthy: true,
  lastSeen: '2026-10-08', employeeTeam: { id: 'team', name: 'Team', role: 'IC' } };
const manager: RemoteDesktopDevice = { deviceId: 'manager', deviceName: 'Manager', isHealthy: true,
  lastSeen: '2026-10-01', employeeTeam: { id: 'team', name: 'Team', role: 'Manager' } };
const sessions = { ic: { sessionId: 'session', sessionToken: 'token', serverPublicKey: 'key' } };

it('defaults to an available manager ahead of an IC with newer activity and cached credentials', () => {
  expect(pickPreferredRemoteDesktopDeviceId([ic, manager], sessions)).toBe('manager');
});
it('falls back to an available IC when the manager is disabled or offline', () => {
  expect(pickPreferredRemoteDesktopDeviceId([ic, { ...manager, enabled: false }], sessions)).toBe('ic');
  expect(pickPreferredRemoteDesktopDeviceId([ic, { ...manager, isHealthy: false }], sessions)).toBe('ic');
});
it('respects an excluded manager during device recovery', () => {
  expect(pickPreferredRemoteDesktopDeviceId([ic, manager], sessions, 'manager')).toBe('ic');
});
it('retains credential reuse when no manager metadata is present', () => {
  expect(pickPreferredRemoteDesktopDeviceId([ { ...manager, employeeTeam: undefined }, ic ], sessions)).toBe('ic');
});
it('never selects a disabled device and handles an empty authorized list', () => {
  expect(pickPreferredRemoteDesktopDeviceId([{ ...manager, enabled: false }], {})).toBeNull();
  expect(pickPreferredRemoteDesktopDeviceId([], {})).toBeNull();
});
