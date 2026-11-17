import { parseReassignmentProject } from './task-reassignment-project';

export const REQUIRED_SYNCED_PROJECT_ARGUMENT = '__requireSyncedProject';

export function parsePrivateEmployeeTaskProject(authenticatedCreate: boolean, required: unknown, value: unknown) {
  if (required === undefined && value === undefined) return;
  if (!authenticatedCreate || required !== true || value === undefined) {
    throw Error('Invalid private employee task project');
  }
  return parseReassignmentProject(value);
}
