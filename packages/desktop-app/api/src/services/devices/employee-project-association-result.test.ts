import type { CallToolResult } from '@aglit-ai/types';
import { confirmsEmployeeProjectAssociation, employeeProjectAssociationFailure } from './employee-project-association-result';

const expected = { taskId: 'et-owner', workspaceId: 'workspace',
  parentTaskId: 'project', action: 'update' as const };
const response = (outcome: Record<string, unknown>, isError = false): CallToolResult => ({
  content: [{ type: 'text', text: 'owner response' }], isError,
  _meta: { result: outcome },
} as CallToolResult);

describe('employee Project association acknowledgement', () => {
  const success = { success: true, action: 'update', task: {
    id: 'et-owner', workspaceId: 'workspace', parentTaskId: 'project',
  } };

  it('requires an exact successful owner task, not merely a non-error envelope', () => {
    expect(confirmsEmployeeProjectAssociation(response(success), expected)).toBe(true);
    expect(confirmsEmployeeProjectAssociation(response({ ...success, success: false }), expected)).toBe(false);
    expect(confirmsEmployeeProjectAssociation(response({ ...success, task: undefined }), expected)).toBe(false);
    expect(confirmsEmployeeProjectAssociation(response(success, true), expected)).toBe(false);
    for (const mismatch of [{ id: 'other' }, { workspaceId: 'other' }, { parentTaskId: 'other' }]) {
      expect(confirmsEmployeeProjectAssociation(response({ ...success,
        task: { ...success.task, ...mismatch } }), expected)).toBe(false);
    }
  });

  it('reports only a bounded failure category without accepting a structured-only receipt', () => {
    expect(employeeProjectAssociationFailure(response(success), expected)).toBeNull();
    expect(employeeProjectAssociationFailure({
      content: [], structuredContent: success,
    } as CallToolResult, expected)).toBe('missing_meta_result_with_structured_content');
    expect(employeeProjectAssociationFailure(response(success, true), expected)).toBe('employee_tool_error');
    expect(employeeProjectAssociationFailure(response({ ...success, task: {
      ...success.task, parentTaskId: undefined,
    } }), expected)).toBe('parent_mismatch');
    expect(employeeProjectAssociationFailure(response({ ...success, task: {
      ...success.task, workspaceId: 'other',
    } }), expected)).toBe('workspace_mismatch');
  });

  it('accepts an exact readback after ambiguous delivery and verifies clearing', () => {
    expect(confirmsEmployeeProjectAssociation(response({ ...success, action: 'get' }),
      { ...expected, action: 'get' })).toBe(true);
    expect(confirmsEmployeeProjectAssociation(response({ ...success, action: 'get',
      task: { ...success.task, parentTaskId: undefined } }),
      { ...expected, action: 'get', parentTaskId: null })).toBe(true);
  });

  it('requires the employee run to confirm its persisted Project on creation', () => {
    const created = { ...success, action: 'run' };
    expect(confirmsEmployeeProjectAssociation(response(created),
      { ...expected, action: 'run' })).toBe(true);
    expect(confirmsEmployeeProjectAssociation(response({ ...created,
      task: { ...success.task, parentTaskId: undefined } }),
      { ...expected, action: 'run' })).toBe(false);
    expect(confirmsEmployeeProjectAssociation(response({ ...created, action: 'create' }),
      { ...expected, action: 'run' })).toBe(false);
  });
});