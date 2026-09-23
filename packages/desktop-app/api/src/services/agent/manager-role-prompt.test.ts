import assert from 'node:assert/strict';
import test from 'node:test';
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
  assert.match(String(prompt), /createTask=false/);
  assert.match(String(prompt), /never initialize or attach a task ID to the manager session/);
  assert.match(String(prompt), /one small, top-level employee task per independent outcome/);
  assert.match(String(prompt), /Do not create parent\/child task hierarchies/);
  assert.match(String(prompt), /check progress and keep follow-ups in its existing employee task/);
  assert.match(String(prompt), /default to a code review mindset/);
  assert.match(String(prompt), /Findings should be the primary output, ordered by severity/);
  assert.match(String(prompt), /residual risks or testing gaps/);
  assert.match(String(prompt), /Never ask the user to foreground or hand off Terminal\/Chrome/);
  assert.match(String(prompt), /never use request_clarification for that purpose/);
  assert.match(String(prompt), /Do not use a fixed per-employee task-count limit/);
  assert.match(String(prompt), /choose a sensible start time or start window/);
  assert.doesNotMatch(String(prompt), /Respect each employee's configured task capacity/);
  assert.doesNotMatch(String(prompt), /do not bypass concurrency limits/);
  assert.equal(withManagerRolePrompt(prompt, 'any-manager', assignments), prompt);
  assert.equal(
    withManagerRolePrompt('Engineering work.', 'any-worker', assignments),
    'Engineering work.'
  );
});

test('names, missing relationships, and ambiguous assignments do not confer manager guidance', () => {
  assert.equal(withManagerRolePrompt('Agle manager', 'agle', assignments), 'Agle manager');
  assert.equal(withManagerRolePrompt(undefined, 'any-manager', []), undefined);
  assert.equal(
    withManagerRolePrompt('Existing', 'any-manager', [...assignments, assignments[0]]),
    'Existing'
  );
});
