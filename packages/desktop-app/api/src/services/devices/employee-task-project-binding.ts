import { parseReassignmentProject } from './task-reassignment-project';

export const REQUIRED_SYNCED_PROJECT_ARGUMENT = '__requireSyncedProject';

export function parsePrivateEmployeeTaskProject(authenticatedCreate: boolean, required: unknown, value: unknown) {
  if (required === undefined && value === undefined) return;
  if (!authenticatedCreate || required !== true || value === undefined) {
    throw Error('Invalid private employee task project');
  }
  return parseReassignmentProject(value);
}

// Keep folder discovery hints out of the signed workspace binding. Older
// p1_task receivers reject project_id even when p1_employee accepts it.
export function withProjectHint<T extends Record<string, unknown>>(input: T): T {
  if (input.project_id === undefined) return input;
  const project_id = input.project_id;
  const rest = { ...input };
  delete rest.project_id;
  if (typeof project_id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(project_id)) {
    throw Error('Expected a project ID or ticket. Omit project_id to discover the folder.');
  }
  const hint = `Project ID: ${project_id}`;
  const add = (text: unknown) => typeof text === 'string' && text.trim()
    ? text.includes(project_id) ? text : `${text}\n\n${hint}`
    : hint;
  return {
    ...rest,
    description: add(input.description),
    ...(typeof input.delegation_message === 'string' && input.delegation_message.trim()
      ? { delegation_message: add(input.delegation_message) } : {}),
  };
}
