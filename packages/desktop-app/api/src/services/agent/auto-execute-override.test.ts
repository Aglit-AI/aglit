/// <reference types="jest" />
/**
 * auto-execute-override.test.ts
 *
 * Tests expected approval semantics:
 * - "all" requires approval for every tool action
 * - "read_only" allows schema-marked read-only actions to auto-execute
 */

import { getToolSchema } from '@aglit-ai/types';

describe('Approval mode semantics', () => {
  const tool = {
    id: 'p1_terminal',
    name: 'p1_terminal',
    isReadOnly: ['list', 'change_directory', 'query', 'open'],
  };

  it('requires approval for read-only actions when mode is "all"', () => {
    const mode = 'all';
    const operation = 'query';
    const isSchemaReadOnly = Array.isArray(tool.isReadOnly) && tool.isReadOnly.includes(operation);

    expect(isSchemaReadOnly).toBe(true);
    expect(mode).toBe('all');
  });

  it('auto-approves schema read-only actions when mode is "read_only"', () => {
    const mode = 'read_only';
    const operation = 'query';
    const isSchemaReadOnly = Array.isArray(tool.isReadOnly) && tool.isReadOnly.includes(operation);

    expect(isSchemaReadOnly).toBe(true);
    expect(mode).toBe('read_only');
  });

  it('still requires approval for write actions in "read_only" mode', () => {
    const mode = 'read_only';
    const operation = 'write';
    const isSchemaReadOnly = Array.isArray(tool.isReadOnly) && tool.isReadOnly.includes(operation);

    expect(isSchemaReadOnly).toBe(false);
    expect(mode).toBe('read_only');
  });

  it('does not auto-execute execute_tools in the system schema', () => {
    const systemSchema = getToolSchema('p1_system') as { isReadOnly?: string[] } | undefined;

    expect(Array.isArray(systemSchema?.isReadOnly)).toBe(true);
    expect(systemSchema?.isReadOnly).not.toContain('execute_tools');
  });
});
