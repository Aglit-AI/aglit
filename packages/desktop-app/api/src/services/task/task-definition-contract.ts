import type { Task } from '@aglit-ai/types';

import {
  GeneratedToolInputIssue,
  validateGeneratedToolInput,
  omitRetiredToolScopeInput,
} from '../tool/tool-input-schema-validation';
import { isSupportedPersistentReportTrigger } from './persistent-report-cadence';

export const TASK_DEFINITION_SCHEMA_VERSION = 1 as const;

type TaskRecord = Record<string, unknown>;

export type TaskDefinitionRejection = {
  code:
    | 'invalid_task_definition'
    | 'unsupported_task_schema_version'
    | 'invalid_tool_arguments'
    | 'legacy_migration_conflict';
  message: string;
  taskId?: string;
  ticketId?: string;
  toolId?: string;
  action?: string;
  unknownFields: string[];
  issues: GeneratedToolInputIssue[];
};

export type TaskDefinitionAdmission =
  | { accepted: true; task: Task; migrated: boolean }
  | { accepted: false; rejection: TaskDefinitionRejection };

const isRecord = (value: unknown): value is TaskRecord =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;

export const getTaskDefinitionEmployeeId = (task: Pick<Task, 'sequence'>): string | undefined => {
  const config = isRecord(task.sequence?.tool?.config) ? task.sequence.tool.config : null;
  return nonEmptyString(config?.employeeId);
};

const taskIdentity = (
  record: TaskRecord
): Pick<TaskDefinitionRejection, 'taskId' | 'ticketId'> => ({
  ...(nonEmptyString(record.id) ? { taskId: nonEmptyString(record.id) } : {}),
  ...(nonEmptyString(record.ticketId ?? record.publicTicketId)
    ? { ticketId: nonEmptyString(record.ticketId ?? record.publicTicketId) }
    : {}),
});

const reject = (
  record: TaskRecord,
  code: TaskDefinitionRejection['code'],
  message: string,
  details?: Partial<TaskDefinitionRejection>
): TaskDefinitionAdmission => ({
  accepted: false,
  rejection: {
    code,
    message,
    ...taskIdentity(record),
    unknownFields: details?.unknownFields ?? [],
    issues: details?.issues ?? [],
    ...(details?.toolId ? { toolId: details.toolId } : {}),
    ...(details?.action ? { action: details.action } : {}),
  },
});

const cloneTaskRecord = (record: TaskRecord): TaskRecord =>
  JSON.parse(JSON.stringify(record)) as TaskRecord;

const moveLegacyArgument = (
  args: TaskRecord,
  legacyKey: string,
  canonicalKey: string
): string | null => {
  if (!(legacyKey in args)) return null;
  if (canonicalKey in args && args[canonicalKey] !== args[legacyKey]) {
    return `${legacyKey} conflicts with ${canonicalKey}`;
  }
  if (!(canonicalKey in args)) args[canonicalKey] = args[legacyKey];
  delete args[legacyKey];
  return null;
};

const moveLegacyExecutionMetadata = (
  config: TaskRecord,
  args: TaskRecord,
  legacyValue: unknown
): string | null => {
  if (legacyValue === undefined) return null;
  if (typeof legacyValue !== 'boolean') return 'autoApproveTools must be boolean';
  const metadata = isRecord(config.metadata) ? { ...config.metadata } : {};
  const taskExecution = isRecord(metadata.taskExecution) ? { ...metadata.taskExecution } : {};
  if (
    typeof taskExecution.autoApproveTools === 'boolean' &&
    taskExecution.autoApproveTools !== legacyValue
  ) {
    return 'autoApproveTools conflicts with metadata.taskExecution.autoApproveTools';
  }
  taskExecution.autoApproveTools = legacyValue;
  metadata.taskExecution = taskExecution;
  config.metadata = metadata;
  delete args.autoApproveTools;
  delete config.autoApproveTools;
  return null;
};

/**
 * One-time persisted storage migration. It is deliberately not used for bundled/source tasks or
 * normal tool execution, so historical aliases never become accepted runtime inputs.
 */
export function migratePersistedTaskDefinitionV0(
  value: unknown
): TaskDefinitionAdmission | { accepted: true; task: TaskRecord; migrated: true } {
  const source = isRecord(value) ? value : {};
  if (!isRecord(value)) {
    return reject(source, 'invalid_task_definition', 'task definition must be an object');
  }
  const version = source.schemaVersion;
  if (version === TASK_DEFINITION_SCHEMA_VERSION) {
    return { accepted: true, task: source as unknown as Task, migrated: false };
  }
  if (version !== undefined && version !== 0) {
    return reject(
      source,
      'unsupported_task_schema_version',
      `unsupported task schemaVersion ${String(version)}`
    );
  }

  const migrated = cloneTaskRecord(source);
  const sequence = isRecord(migrated.sequence) ? migrated.sequence : null;
  const node = isRecord(sequence?.tool) ? sequence.tool : null;
  const config = isRecord(node?.config) ? { ...node.config } : null;
  const args = isRecord(config?.arguments) ? { ...config.arguments } : {};
  if (sequence && config && node) {
    if (node.type === 'call-tool' && !nonEmptyString(node.id)) {
      node.id = 'task-tool';
    }
    const toolId = nonEmptyString(config.toolId);
    const isChatTool = toolId === 'p1_chat' || toolId === 'p1_system_chat';
    const conflicts = (
      isChatTool
        ? [
            moveLegacyArgument(args, 'chatModel', 'chat_model'),
            moveLegacyArgument(args, 'reasoningEffort', 'reasoning_effort'),
            moveLegacyArgument(args, 'workspaceId', 'workspace_id'),
            moveLegacyArgument(config, 'chatModel', 'chat_model'),
            moveLegacyArgument(config, 'reasoningEffort', 'reasoning_effort'),
          ]
        : []
    ).filter((entry): entry is string => Boolean(entry));
    const providerSettings =
      isChatTool && isRecord(args.providerSettings) ? args.providerSettings : null;
    if (providerSettings) {
      const providerSettingMigrations = [
        ['chatProvider', 'provider'],
        ['chatModel', 'chat_model'],
        ['reasoningEffort', 'reasoning_effort'],
      ] as const;
      for (const [legacyKey, canonicalKey] of providerSettingMigrations) {
        if (providerSettings[legacyKey] === undefined) continue;
        if (
          args[canonicalKey] !== undefined &&
          args[canonicalKey] !== providerSettings[legacyKey]
        ) {
          conflicts.push(`providerSettings.${legacyKey} conflicts with ${canonicalKey}`);
        } else if (args[canonicalKey] === undefined) {
          args[canonicalKey] = providerSettings[legacyKey];
        }
      }
      delete args.providerSettings;
    }
    if ('chat_model' in config) {
      if (!('chat_model' in args)) args.chat_model = config.chat_model;
      delete config.chat_model;
    }
    if ('reasoning_effort' in config) {
      if (!('reasoning_effort' in args)) args.reasoning_effort = config.reasoning_effort;
      delete config.reasoning_effort;
    }
    const autoApproveTools =
      args.autoApproveTools !== undefined ? args.autoApproveTools : config.autoApproveTools;
    const metadataConflict = moveLegacyExecutionMetadata(config, args, autoApproveTools);
    if (metadataConflict) conflicts.push(metadataConflict);
    if (conflicts.length > 0) {
      return reject(
        source,
        'legacy_migration_conflict',
        `legacy task migration conflict: ${conflicts.join('; ')}`
      );
    }
    config.arguments = args;
    node.config = config;
    sequence.tool = node;
    migrated.sequence = sequence;
  }
  delete migrated.schemaVersion;
  return { accepted: true, task: migrated, migrated: true };
}

export function validateTaskDefinition(
  value: unknown,
  options: { persisted: boolean }
): TaskDefinitionAdmission {
  const source = isRecord(value) ? value : {};
  if (!isRecord(value)) {
    return reject(source, 'invalid_task_definition', 'task definition must be an object');
  }
  if (
    options.persisted &&
    source.schemaVersion !== undefined &&
    source.schemaVersion !== TASK_DEFINITION_SCHEMA_VERSION
  ) {
    return reject(
      source,
      'unsupported_task_schema_version',
      `unsupported task schemaVersion ${String(source.schemaVersion)}`
    );
  }

  for (const field of ['id', 'name', 'createdAt', 'updatedAt'] as const) {
    if (!nonEmptyString(source[field])) {
      return reject(source, 'invalid_task_definition', `task definition requires ${field}`);
    }
  }
  if (!['draft', 'active', 'paused', 'ready_for_review', 'completed', 'cancelled'].includes(String(source.status))) {
    return reject(source, 'invalid_task_definition', 'task definition has invalid status');
  }
  if (!Array.isArray(source.trigger)) {
    return reject(source, 'invalid_task_definition', 'task definition requires trigger array');
  }

  const sequence = isRecord(source.sequence) ? source.sequence : null;
  const node = isRecord(sequence?.tool) ? sequence.tool : null;
  const config = isRecord(node?.config) ? node.config : null;
  const toolId = nonEmptyString(config?.toolId);
  if (
    !config ||
    node?.type !== 'call-tool' ||
    !nonEmptyString(node.id) ||
    !toolId ||
    !nonEmptyString(config?.employeeId)
  ) {
    return reject(
      source,
      'invalid_task_definition',
      'task definition has no executable call-tool entry point'
    );
  }
  if (source.reportHandoffPolicy !== undefined) {
    const supportedRecurringReport =
      source.trigger.length === 1 && isSupportedPersistentReportTrigger(source.trigger[0]);
    if (
      source.reportHandoffPolicy !== 'hourly_persistent_chat' ||
      source.kind === 'project' ||
      !supportedRecurringReport ||
      toolId !== 'p1_chat' ||
      !isRecord(config.arguments) ||
      config.arguments.action !== 'send_message'
    ) {
      return reject(
        source,
        'invalid_task_definition',
        'persistent report policy requires a supported recurring workspace task with a chat message entry point'
      );
    }
  }
  let effectiveToolId = toolId;
  const args = isRecord(config.arguments) ? { ...config.arguments } : {};
  // Manager tracking records used to store p1_task run + employee_id. That
  // sequence is now p1_employee; leaving it in place makes getTaskForExecution
  // return null, so continue thinks the task is missing and create 500s.
  if (
    toolId === 'p1_task' &&
    args.action === 'run' &&
    typeof args.employee_id === 'string' &&
    args.employee_id.trim().length > 0
  ) {
    const delegatedTaskId =
      (typeof args.taskId === 'string' && args.taskId.trim()) ||
      (typeof args.task_id === 'string' && args.task_id.trim()) ||
      '';
    effectiveToolId = 'p1_employee';
    config.toolId = 'p1_employee';
    const migratedArgs: Record<string, unknown> = {
      action: 'run',
      employee_id: args.employee_id.trim(),
      ...(delegatedTaskId ? { taskId: delegatedTaskId } : {}),
    };
    Object.keys(args).forEach(key => {
      delete args[key];
    });
    Object.assign(args, migratedArgs);
    config.arguments = args;
  }
  if (
    effectiveToolId === 'p1_chat' &&
    args.action === 'send_message' &&
    source.complexity !== undefined &&
    args.reasoning_effort !== undefined &&
    source.complexity !== args.reasoning_effort
  ) {
    return reject(
      source,
      'invalid_tool_arguments',
      'Task complexity conflicts with explicit chat reasoning_effort. Use the same value or omit one; execution will not silently override an explicit setting.',
      {
        toolId: effectiveToolId,
        action: 'send_message',
        issues: [
          {
            path: 'sequence.tool.config.arguments.reasoning_effort',
            code: 'invalid_value',
            message: 'must match task complexity when both are supplied',
          },
        ],
      }
    );
  }
  const validation = validateGeneratedToolInput(effectiveToolId, args);
  if (!validation.ok) {
    return reject(
      source,
      'invalid_tool_arguments',
      `task tool arguments do not match generated ${effectiveToolId}${validation.action ? `/${validation.action}` : ''} schema`,
      {
        toolId: effectiveToolId,
        ...(validation.action ? { action: validation.action } : {}),
        unknownFields: validation.unknownFields,
        issues: validation.issues,
      }
    );
  }

  return {
    accepted: true,
    migrated: false,
    task: source as unknown as Task,
  };
}

export function normalizeLegacyTaskKind<RecordType extends object>(record: RecordType): RecordType {
  if ((record as { kind?: unknown }).kind !== 'project') return record;
  const migrated: RecordType & TaskRecord = { ...record, kind: 'task', trigger: [] };
  delete migrated.nextRunAt;
  delete migrated.reportHandoffPolicy;
  return migrated;
}

export function migrateAndValidatePersistedTaskDefinition(value: unknown): TaskDefinitionAdmission {
  const cleaned = isRecord(value) ? normalizeLegacyTaskKind(cloneTaskRecord(value)) : value;
  if (isRecord(cleaned)) {
    delete cleaned.workspaceId;
    delete cleaned.workspace_id;
    const sequence = isRecord(cleaned.sequence) ? cleaned.sequence : null;
    const tool = isRecord(sequence?.tool) ? sequence.tool : null;
    const config = isRecord(tool?.config) ? tool.config : null;
    if (isRecord(config) && isRecord(config.arguments) && typeof config.toolId === 'string') {
      config.arguments = omitRetiredToolScopeInput(config.toolId, config.arguments);
      // Older saved follow-ups used this queue_message hint on send_message.
      // A direct send to the task's own chat already resumes that session.
      const args = config.arguments;
      if (config.toolId === 'p1_chat' && isRecord(args) && args.action === 'send_message' &&
          args.resume_inactive_session === true && nonEmptyString(args.session_id) &&
          args.session_id === cleaned.chatSessionId) {
        delete args.resume_inactive_session;
      }
      // Some schedules saved their own task UUID as an existing-chat lookup
      // before they had a chat. Let the scheduler reserve the first run's chat.
      if (config.toolId === 'p1_chat' && isRecord(args) && args.action === 'send_message' &&
          !cleaned.isSystemTask && nonEmptyString(cleaned.id) && args.task_id === cleaned.id &&
          !cleaned.chatSessionId && !cleaned.chatTarget && !cleaned.latestRunChatSessionId &&
          !cleaned.delegatedExecution && !cleaned.reassignment && !cleaned.reportHandoffPolicy &&
          Array.isArray(cleaned.trigger) && cleaned.trigger.length === 1 &&
          isRecord(cleaned.trigger[0]) && cleaned.trigger[0].type === 'time' &&
          !('session_id' in args || 'create_session_id' in args || 'employee_id' in args ||
            'sessionId' in args || 'createSessionId' in args || 'employeeId' in args || 'taskId' in args)) {
        delete args.task_id;
        args.create_session_id = '{{workflow.sessionId}}';
      }
      if (config.toolId === 'p1_task' && isRecord(config.arguments) && config.arguments.action === 'record_project_progress')
        config.arguments.action = 'record_task_progress';
    }
  }
  const routingHintsRemoved = JSON.stringify(cleaned) !== JSON.stringify(value);
  const migration = migratePersistedTaskDefinitionV0(cleaned);
  if (!migration.accepted) return migration;
  const validation = validateTaskDefinition(migration.task, { persisted: false });
  if (!validation.accepted) return validation;
  return {
    accepted: true,
    migrated: migration.migrated || routingHintsRemoved,
    task: {
      ...validation.task,
      schemaVersion: TASK_DEFINITION_SCHEMA_VERSION,
    } as Task,
  };
}
