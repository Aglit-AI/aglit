import assert from 'node:assert/strict';
import type { EmployeeDeviceAssignment } from '@aglit-ai/types/device-registration';
import { MANAGER_ROLE_PROMPT, withManagerRolePrompt } from './manager-role-prompt';

const assignments = [
  { employeeId: 'lead', agentId: 'any-manager', primaryLaptopDeviceId: 'lead-device' },
  {
    employeeId: 'worker',
    agentId: 'any-worker',
    primaryLaptopDeviceId: 'worker-device',
    managerEmployeeId: 'lead',
  },
] as EmployeeDeviceAssignment[];

test('applies shared guidance by reporting relationship and preserves custom objectives', () => {
  const prompt = withManagerRolePrompt('Deliver accounting work.', 'any-manager', assignments);
  assert.equal(prompt, `Deliver accounting work.\n\n${MANAGER_ROLE_PROMPT}`);
  assert.equal(withManagerRolePrompt(prompt, 'any-manager', assignments), prompt);
  assert.equal(
    withManagerRolePrompt('Engineering work.', 'any-worker', assignments),
    'Engineering work.'
  );
});

test('managers dispatch independent outcomes before waiting and isolate human-input blockers', () => {
  assert.ok(MANAGER_ROLE_PROMPT.length < 4_000);
  assert.match(MANAGER_ROLE_PROMPT, /dispatch them before waiting/);
  assert.match(MANAGER_ROLE_PROMPT, /continue all unblocked assignments/);
  assert.match(MANAGER_ROLE_PROMPT, /reclaim unfinished inputs yourself or transfer them/);
  assert.match(MANAGER_ROLE_PROMPT, /Before final delivery, pause delegated tasks whose work was reclaimed/);
  assert.match(MANAGER_ROLE_PROMPT, /Reproduce surprising failures and assign a bounded recovery/);
  assert.match(MANAGER_ROLE_PROMPT, /createTask=true when you own substantial review or consolidation/);
  assert.match(MANAGER_ROLE_PROMPT, /false for a pure handoff/);
  assert.match(MANAGER_ROLE_PROMPT, /do not mistake missing roster data for an empty team/);
  assert.match(
    MANAGER_ROLE_PROMPT,
    /Never recover a rejected delegation by dropping the instructions/
  );
  assert.match(MANAGER_ROLE_PROMPT, /correct that same employee task with continue/);
});

test('names, missing relationships, and ambiguous assignments do not confer manager guidance', () => {
  assert.equal(withManagerRolePrompt('Agle manager', 'agle', assignments), 'Agle manager');
  assert.equal(withManagerRolePrompt(undefined, 'any-manager', []), undefined);
  assert.equal(
    withManagerRolePrompt('Existing', 'any-manager', [...assignments, assignments[0]]),
    'Existing'
  );
});
