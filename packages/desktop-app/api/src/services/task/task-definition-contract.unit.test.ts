/// <reference types="jest" />

import {
  getTaskDefinitionAgentId,
  migrateAndValidatePersistedTaskDefinition,
  migratePersistedTaskDefinitionV0,
  validateTaskDefinition,
} from './task-definition-contract';
import { validateGeneratedToolInput } from '../tool/tool-input-schema-validation';

const baseTask = (argumentsValue: Record<string, unknown>) => ({
  id: 'task-contract-test',
  ticketId: 'AGLE-TEST',
  name: 'Validate generated contract',
  status: 'active',
  trigger: [
    {
      type: 'time',
      frequency: 'once',
      startDate: '2026-07-23T00:00:00.000Z',
    },
  ],
  sequence: {
    tool: {
      id: 'task-tool',
      type: 'call-tool',
      config: {
        agentId: 'aglit-agle-agent',
        toolId: 'p1_chat',
        arguments: argumentsValue,
      },
    },
  },
  createdAt: '2026-07-23T00:00:00.000Z',
  updatedAt: '2026-07-23T00:00:00.000Z',
});

describe('persisted task definition contract', () => {
  it('admits a workspace-neutral hourly report policy only for chat schedules', () => {
    const valid = {
      ...baseTask({ action: 'send_message', message: 'Report team progress.' }),
      workspaceId: 'a-new-workspace',
      reportHandoffPolicy: 'hourly_persistent_chat',
      trigger: [
        {
          type: 'time',
          frequency: 'hourly',
          startDate: '2026-10-01',
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
        },
      ],
    };
    expect(validateTaskDefinition(valid, { persisted: false }).accepted).toBe(true);
    const halfHourly = {
      ...valid,
      trigger: [
        {
          type: 'time',
          frequency: 'custom',
          cronExpression: '*/30 * * * *',
          startDate: '2026-10-01',
          timeOfDay: '09:00',
          timezone: 'America/Los_Angeles',
        },
      ],
    };
    expect(validateTaskDefinition(halfHourly, { persisted: false }).accepted).toBe(true);
    expect(
      validateTaskDefinition(
        { ...halfHourly, trigger: [...halfHourly.trigger, ...valid.trigger] },
        { persisted: false }
      ).accepted
    ).toBe(false);
    expect(
      validateTaskDefinition(
        { ...halfHourly, trigger: [{ ...halfHourly.trigger[0], cronExpression: '*/15 * * * *' }] },
        { persisted: false }
      ).accepted
    ).toBe(false);
    expect(
      validateTaskDefinition({ ...valid, trigger: baseTask({}).trigger }, { persisted: false })
        .accepted
    ).toBe(false);
    expect(
      validateTaskDefinition({ ...valid, reportHandoffPolicy: 'unknown' }, { persisted: false })
        .accepted
    ).toBe(false);
  });

  it('reads the owning agent from the canonical task sequence', () => {
    expect(getTaskDefinitionAgentId(baseTask({ action: 'send_message' }) as any)).toBe(
      'aglit-agle-agent'
    );
  });

  it('migrates only known v0 fields and stamps v1 after full validation', () => {
    const legacy = baseTask({
      action: 'send_message',
      message: 'Run the scheduled task.',
      chatModel: 'gpt-5.6',
      reasoningEffort: 'high',
      autoApproveTools: true,
    });
    const sequence = legacy.sequence.tool;
    delete (sequence as { id?: string }).id;

    const admission = migrateAndValidatePersistedTaskDefinition(legacy);

    expect(admission.accepted).toBe(true);
    if (!admission.accepted) return;
    expect(admission.migrated).toBe(true);
    expect((admission.task as { schemaVersion?: number }).schemaVersion).toBe(1);
    expect(admission.task.sequence.tool.id).toBe('task-tool');
    expect(admission.task.sequence.tool.config.arguments).toMatchObject({
      action: 'send_message',
      message: 'Run the scheduled task.',
      chat_model: 'gpt-5.6',
      reasoning_effort: 'high',
    });
    expect(admission.task.sequence.tool.config.arguments).not.toHaveProperty('chatModel');
    expect(admission.task.sequence.tool.config.arguments).not.toHaveProperty('reasoningEffort');
    expect(admission.task.sequence.tool.config.arguments).not.toHaveProperty('autoApproveTools');
    expect(admission.task.sequence.tool.config.metadata).toMatchObject({
      taskExecution: { autoApproveTools: true },
    });
  });

  it('rewrites legacy manager p1_task run+employee_id sequences to p1_employee', () => {
    const legacy = {
      id: 'et-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      ticketId: 'AGLI-103',
      name: 'Restore command output',
      status: 'paused',
      trigger: [{ type: 'time', frequency: 'once', startDate: '2026-09-16T00:00:00.000Z' }],
      sequence: {
        tool: {
          id: 'delegate-et-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
          type: 'call-tool',
          config: {
            agentId: 'aglit-mike-agent',
            toolId: 'p1_task',
            arguments: {
              action: 'run',
              employee_id: 'employee-ecc0ab8810cb1ebf',
              taskId: 'et-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            },
          },
        },
      },
      createdAt: '2026-09-16T00:00:00.000Z',
      updatedAt: '2026-09-16T00:00:00.000Z',
      schemaVersion: 1,
    };

    const admission = migrateAndValidatePersistedTaskDefinition(legacy);

    expect(admission.accepted).toBe(true);
    if (!admission.accepted) return;
    expect(admission.task.sequence.tool.config.toolId).toBe('p1_employee');
    expect(admission.task.sequence.tool.config.arguments).toEqual({
      action: 'run',
      employee_id: 'employee-ecc0ab8810cb1ebf',
      taskId: 'et-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    });
  });

  it('does not stamp v1 when migrated arguments fail the generated action schema', () => {
    const admission = migrateAndValidatePersistedTaskDefinition(
      baseTask({
        action: 'send_message',
        message: 'Run the scheduled task.',
        unknownTaskArgument: true,
      })
    );

    expect(admission.accepted).toBe(false);
    if (admission.accepted) return;
    expect(admission.rejection).toMatchObject({
      code: 'invalid_tool_arguments',
      taskId: 'task-contract-test',
      ticketId: 'AGLE-TEST',
      toolId: 'p1_chat',
      action: 'send_message',
      unknownFields: ['unknownTaskArgument'],
    });
  });

  it('never migrates bundled/source definitions', () => {
    const legacySource = baseTask({
      action: 'send_message',
      message: 'Run the scheduled task.',
      chatModel: 'gpt-5.6',
    });

    const admission = validateTaskDefinition(legacySource, { persisted: false });

    expect(admission.accepted).toBe(false);
    if (admission.accepted) return;
    expect(admission.rejection).toMatchObject({
      code: 'invalid_tool_arguments',
      unknownFields: ['chatModel'],
    });
  });

  it('rejects conflicting historical aliases during the one-time migration', () => {
    const admission = migratePersistedTaskDefinitionV0(
      baseTask({
        action: 'send_message',
        message: 'Run the scheduled task.',
        chatModel: 'legacy-model',
        chat_model: 'canonical-model',
      })
    );

    expect(admission.accepted).toBe(false);
    if (admission.accepted) return;
    expect(admission.rejection.code).toBe('legacy_migration_conflict');
  });
});

describe('representative generated first-party action contracts', () => {
  it.each([
    ['p1_chat', { action: 'send_message', message: 'hello' }],
    ['p1_task', { action: 'get', taskId: 'task-id' }],
    ['p1_desktop', { action: 'list' }],
    ['p1_system', { action: 'get_chat_config' }],
  ])('accepts canonical %s input from its generated action schema', (toolId, args) => {
    expect(validateGeneratedToolInput(toolId, args)).toEqual({ ok: true });
  });

  it.each([
    ['p1_chat', { action: 'send_message', message: 'hello', unexpected: true }],
    ['p1_task', { action: 'get', taskId: 'task-id', unexpected: true }],
    ['p1_desktop', { action: 'list', unexpected: true }],
    ['p1_system', { action: 'get_chat_config', unexpected: true }],
  ])('rejects unknown %s input before execution', (toolId, args) => {
    const validation = validateGeneratedToolInput(toolId, args);
    expect(validation.ok).toBe(false);
    if (validation.ok) return;
    expect(validation.unknownFields).toEqual(['unexpected']);
  });
});

it('rejects conflicting task and chat reasoning before scheduling', () => {
  const task = {
    ...baseTask({ action: 'send_message', message: 'Benchmark', reasoning_effort: 'medium' }),
    complexity: 'low',
    schemaVersion: 1,
  };
  expect(validateTaskDefinition(task, { persisted: false })).toMatchObject({
    accepted: false,
    rejection: { code: 'invalid_tool_arguments' },
  });
  expect(
    validateTaskDefinition({ ...task, complexity: 'medium' }, { persisted: false })
  ).toMatchObject({ accepted: true });
});
