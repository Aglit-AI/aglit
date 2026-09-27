import assert from 'node:assert/strict';
import test from 'node:test';
import registry from './managed-device-registry.json';
import { buildManagedDeviceAgentEmailBoxes } from './managed-device-email-boxes';
import { normalizeManagedDeviceRegistry } from './managed-device-registry-types';

const devices = normalizeManagedDeviceRegistry(registry);

test('each employee forwards through the mailbox assigned to their team', () => {
  const expectedMailboxes: Record<string, string> = {
    Agle: 'allen@aglit.ai',
    Eglit: 'allen@aglit.ai',
    Mike: 'allen@aglit.ai',
    Miki: 'allen@aglit.ai',
    Brian: 'allen@aglit.ai',
    Iris: 'allen@aglit.ai',
    Milly: 'allen@aglit.ai',
  };

  for (const [name, mailbox] of Object.entries(expectedMailboxes)) {
    const device = devices.find(entry => entry.deviceName === name);
    assert.ok(device, `Missing employee ${name}`);
    assert.equal(device.emailTaskTriggers?.enabled, true);
    assert.equal(device.emailTaskTriggers.forwardingMailbox, mailbox);
    assert.deepEqual(buildManagedDeviceAgentEmailBoxes(device), [
      {
        agentId: `aglit-${name.toLowerCase()}-agent`,
        actualEmail: mailbox,
        emailAlias: `${name.toLowerCase()}@aglit.ai`,
      },
    ]);
  }
});

test('operator-only and unconfigured mailboxes never inherit the Demo mailbox', () => {
  const operator = devices.find(device => device.deviceName === 'Lucas');
  assert.ok(operator);
  assert.equal(buildManagedDeviceAgentEmailBoxes(operator), undefined);

  const unconfigured = {
    ...devices.find(device => device.deviceName === 'Eglit')!,
    emailTaskTriggers: { enabled: true },
  };
  assert.equal(buildManagedDeviceAgentEmailBoxes(unconfigured), undefined);
});