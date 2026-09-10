import { resolveEmployeeHandoffState } from './employee-task-handoff-state';

it('does not equate task lifecycle or successful admission with running', () => {
  expect(resolveEmployeeHandoffState('create', { task: { status: 'active' } }, false).admission_status).toBe('created');
  expect(resolveEmployeeHandoffState('get', { status: 'active' }, false).admission_status).toBe('unknown');
  expect(resolveEmployeeHandoffState('run', { status: 'started' }, false).admission_status).toBe('started');
  expect(resolveEmployeeHandoffState('run', { status: 'running' }, false).admission_status).toBe('unknown');
  expect(resolveEmployeeHandoffState('run', { task: { status: 'active' } }, true).admission_status).toBe('unknown');
});

it.each([{}, { status: undefined }, { status: null }, { status: 42 }, [], null])(
  'does not confirm running from an empty or malformed durable receipt: %p',
  durable_state => {
    expect(resolveEmployeeHandoffState('get_run', { status: 'running', durable_state }, false).admission_status).toBe('unknown');
  }
);

it('maps pending and starting to queued without claiming execution', () => {
  expect(resolveEmployeeHandoffState('get_run', { durable_state: { status: 'starting' } }, false).admission_status).toBe('queued');
  expect(resolveEmployeeHandoffState('run', { status: 'pending' }, false).admission_status).toBe('queued');
});

it('uses durable queued state even when the run envelope says running', () => {
  expect(resolveEmployeeHandoffState('get_run', { status: 'running', durable_state: {
    status: 'queued', wait_reason: 'max_concurrency',
  } }, false)).toEqual({
    admission_status: 'queued', admission_reason: 'Waiting for capacity on the employee laptop',
    start_criteria: 'Waiting for capacity on the employee laptop',
  });
});

it.each(['create', 'run', 'get'])('exposes the recovered draft prerequisite without inferring admission for %s', action => {
  expect(resolveEmployeeHandoffState(action, { task: { status: 'draft', nextRunAt: '2026-09-10T09:00:00Z' } }, true)).toEqual({
    admission_status: 'unknown', admission_reason: undefined,
    start_criteria: 'Activate the draft task before requesting execution',
  });
});

it('does not replace confirmed durable execution with a draft lifecycle prerequisite', () => {
  expect(resolveEmployeeHandoffState('get_run', {
    task: { status: 'draft' }, durable_state: { status: 'running' },
  }, false)).toEqual({
    admission_status: 'running', admission_reason: undefined, start_criteria: 'Assistant execution confirmed',
  });
});

it('requires an explicit durable running state and preserves backend start criteria', () => {
  expect(resolveEmployeeHandoffState('get_run', { durable_state: { status: 'running' } }, false).admission_status).toBe('running');
  expect(resolveEmployeeHandoffState('pause_until', { durable_state: {
    status: 'waiting', condition_label: 'After Verify authentication completes',
  } }, false).start_criteria).toBe('After Verify authentication completes');
  expect(resolveEmployeeHandoffState('create', { task: { nextRunAt: '2026-09-10T09:00:00Z' } }, false).start_criteria).toBe('Scheduled for 2026-09-10T09:00:00Z');
});
