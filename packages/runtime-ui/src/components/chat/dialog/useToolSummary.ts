import { createToolPresentation } from '@aglit-ai/types';
import { useMemo } from 'react';

import type { ExtendedJSONSchema, ToolExecutionRecord } from '@aglit-ai/types';
import { ALWAYS_ENABLED_TOOL_IDS, getToolSchema } from '@aglit-ai/types';

import type { MCPTool } from '../../../types/toolTypes';
import type { ToolSummaryItem } from '../shared/ToolSummaryRow';
import { resolveToolPresentationModel } from '../../../stores/toolPresentationStore';
import { normalizeTodoAction } from '../shared/todoActions';

interface UseToolSummaryArgs {
  executions: ToolExecutionRecord[];
  availableToolsById: Map<string, MCPTool>;
  agentToolIds?: string[] | null;
  sessionToolIds?: string[] | null;
  isRemoteMcpChannel: boolean;
}

const buildOperationLabel = (
  result: Record<string, unknown> | undefined
): { operation: string | null; operationLabel: string | null } => {
  if (!result) return { operation: null, operationLabel: null };
  const operation = result.operation as string | undefined;
  if (typeof operation !== 'string' || operation.trim().length === 0) {
    return { operation: null, operationLabel: null };
  }

  const operationLabels: Record<string, string> = {
    // CRUD operations
    created: 'Create',
    updated: 'Update',
    deleted: 'Delete',
    cloned: 'Clone',
    // Action-based operations
    list: 'List',
    create: 'Create',
    read: 'Read',
    update: 'Update',
    delete: 'Delete',
    search: 'Search',
    complete: 'Complete',
    send: 'Send',
    open: 'Open',
    close: 'Close',
    switch: 'Switch',
    get_directions: 'Get Directions',
    search_location: 'Search Location',
    open_location: 'Open Location',
    search_nearby: 'Search Nearby',
    list_lists: 'List Lists',
    list_folders: 'List Folders',
    create_list: 'Create List',
    list_albums: 'List Albums',
    list_photos: 'List Photos',
    export: 'Export',
    read_inbox: 'Read Inbox',
    read_message: 'Read Message',
    list_mailboxes: 'List Mailboxes',
  };

  const label = operationLabels[operation] || operation;
  return { operation, operationLabel: label };
};

const normalizeSchema = (schema: ExtendedJSONSchema | null | undefined) => schema ?? undefined;

const extractOperationMeta = (
  schema: ExtendedJSONSchema | undefined
): Array<{ name: string; label: string; description?: string }> => {
  const properties = (schema?.properties as Record<string, any> | undefined) ?? {};
  const candidate = properties.action ?? properties.operation;
  const enumValues = candidate?.enum;
  if (!Array.isArray(enumValues)) {
    return [];
  }
  const presentation = candidate?.x_enum_presentation as Record<string, unknown> | undefined;
  return enumValues
    .filter((value): value is string => typeof value === 'string')
    .map(value => ({
      name: value,
      label: value.replace(/_/g, ' '),
      description:
        typeof presentation?.[value] === 'string' ? String(presentation[value]).trim() : undefined,
    }));
};

export function useToolSummary({
  executions,
  availableToolsById,
  agentToolIds,
  sessionToolIds,
  isRemoteMcpChannel,
}: UseToolSummaryArgs): ToolSummaryItem[] {
  return useMemo(() => {
    const normalizeTodoSummaryToolName = (toolName: string): string => {
      const normalizedToolName = toolName.trim().toLowerCase();
      if (
        normalizedToolName === 'p1_system_add_todos' ||
        normalizedToolName === 'p1_system_view_todos' ||
        normalizedToolName === 'p1_system_mark_todo_done'
      ) {
        return 'p1_todo';
      }
      return toolName;
    };

    const resolveTodoSummaryLabel = (
      toolName: string,
      operation: string | null,
      fallbackDisplayName: string
    ): string | null => {
      const normalizedToolName = toolName.trim().toLowerCase();
      if (normalizedToolName === 'p1_system_add_todos') {
        return 'Add Todos';
      }
      if (normalizedToolName === 'p1_system_view_todos') {
        return 'View Todos';
      }
      if (normalizedToolName === 'p1_system_mark_todo_done') {
        return 'Mark Todo Done';
      }
      if (!(normalizedToolName === 'p1_todo' || normalizedToolName.startsWith('p1_todo_'))) {
        return null;
      }
      const todoAction = normalizeTodoAction(operation);
      if (todoAction === 'add') {
        return 'Add Todos';
      }
      if (todoAction === 'view') {
        return 'View Todos';
      }
      if (todoAction === 'mark_done') {
        return 'Mark Todo Done';
      }
      return fallbackDisplayName;
    };

    const executionStats = new Map<
      string,
      {
        name: string;
        displayName: string;
        icon: string | null;
        count: number;
        operations: Map<string, { label: string; count: number }>;
      }
    >();

    executions.forEach(exec => {
      const rawName = exec?.toolName ?? 'Unknown Tool';
      const name = normalizeTodoSummaryToolName(rawName);
      const result = exec?.result as Record<string, unknown> | undefined;
      const { operation, operationLabel } = buildOperationLabel(result);

      const metadata = exec?.metadata as Record<string, unknown> | undefined;
      const presentation = resolveToolPresentationModel({ execution: exec });
      const metadataDisplayName =
        typeof metadata?.displayName === 'string' && metadata.displayName.trim().length > 0
          ? metadata.displayName.trim()
          : null;
      const execDisplayName =
        typeof exec?.displayName === 'string' && exec.displayName.trim().length > 0
          ? exec.displayName.trim()
          : null;
      let displayName =
        presentation.displayName ?? metadataDisplayName ?? execDisplayName ?? name;
      const todoSummaryLabel = resolveTodoSummaryLabel(rawName, operation, displayName);

      if (todoSummaryLabel) {
        displayName = todoSummaryLabel;
      } else if (operationLabel) {
        displayName = `${operationLabel} ${displayName}`;
      }

      displayName = createToolPresentation({ toolName: name, displayName }).displayName;

      const icon = presentation.icon;

      const existing = executionStats.get(name);
      if (existing) {
        existing.count += 1;
        if (!existing.icon && icon) existing.icon = icon;
        if (existing.displayName === name && displayName !== name) {
          existing.displayName = displayName;
        }
        if (operation) {
          const existingOperation = existing.operations.get(operation);
          if (existingOperation) {
            existingOperation.count += 1;
            const todoOperationLabel = resolveTodoSummaryLabel(
              name,
              operation,
              existingOperation.label
            );
            if (todoOperationLabel) {
              existingOperation.label = todoOperationLabel;
            }
          } else {
            const fallbackOperationLabel = operationLabel ?? operation;
            existing.operations.set(operation, {
              label: resolveTodoSummaryLabel(name, operation, fallbackOperationLabel) ?? fallbackOperationLabel,
              count: 1,
            });
          }
        }
      } else {
        const operations = new Map<string, { label: string; count: number }>();
        if (operation) {
          const fallbackOperationLabel = operationLabel ?? operation;
          operations.set(operation, {
            label: resolveTodoSummaryLabel(name, operation, fallbackOperationLabel) ?? fallbackOperationLabel,
            count: 1,
          });
        }
        executionStats.set(name, { name, displayName, icon, count: 1, operations });
      }
    });

    const toolIdSource =
      Array.isArray(sessionToolIds) && sessionToolIds.length > 0
        ? sessionToolIds
        : Array.isArray(agentToolIds) && agentToolIds.length > 0
          ? agentToolIds
          : [];
    const toolIdSet = new Set<string>(toolIdSource);
    if (!Array.isArray(sessionToolIds) || sessionToolIds.length === 0) {
      ALWAYS_ENABLED_TOOL_IDS.forEach(id => toolIdSet.add(id));
    }

    if (!isRemoteMcpChannel) {
      toolIdSet.delete('p1_system_copy_user_message');
      toolIdSet.delete('p1_system_copy_assistant_response');
      toolIdSet.delete('p1_system_start_session');
      toolIdSet.delete('p1_system_stop_session');
    }

    const toolList = toolIdSet.size > 0 ? Array.from(toolIdSet) : Array.from(executionStats.keys());

    const buildOperationSummaries = (
      operations: Array<{ name: string; label: string; description?: string }>,
      isReadOnlySetting: boolean | string[] | undefined
    ) =>
      operations.map(operation => ({
        ...operation,
        isReadOnly:
          isReadOnlySetting === true ||
          (Array.isArray(isReadOnlySetting) && isReadOnlySetting.includes(operation.name)),
      }));

    return toolList.map(id => {
      const toolId = id.split('::')[0];
      const executionMeta = executionStats.get(id);
      const availableMeta = availableToolsById.get(toolId);
      const schema = getToolSchema(toolId);
      const schemaDisplayName = schema?.displayName;
      const displayName =
        (availableMeta?.displayName as string | undefined)?.trim() ||
        executionMeta?.displayName ||
        schemaDisplayName ||
        toolId;
      const icon =
        executionMeta?.icon ||
        (availableMeta?.appIcon as string | undefined) ||
        (availableMeta?.icon as string | undefined) ||
        resolveToolPresentationModel({
          execution: {
            toolName: toolId,
            toolId,
            arguments: {},
            metadata: availableMeta as any,
            result: null,
          } as unknown as ToolExecutionRecord,
        }).icon;
      const count = executionMeta?.count ?? 0;

      const isReadOnlySetting = availableMeta?.isReadOnly;
      const isReadOnly =
        isReadOnlySetting === true ||
        (Array.isArray(isReadOnlySetting) && isReadOnlySetting.length > 0);
      const operations = extractOperationMeta(
        normalizeSchema(availableMeta?.inputSchema) ?? normalizeSchema(schema?.inputSchema)
      );
      const observedOperations = executionMeta?.operations ?? new Map();
      const operationSummaries = buildOperationSummaries(
        operations.length > 0
          ? operations
          : Array.from(observedOperations.keys()).map(name => ({
              name,
              label: observedOperations.get(name)?.label ?? name.replace(/_/g, ' '),
            })),
        isReadOnlySetting
      ).map(operation => ({
        ...operation,
        count: observedOperations.get(operation.name)?.count ?? 0,
      }));
      return {
        name: toolId,
        displayName,
        icon: icon ?? null,
        count,
        isReadOnly,
        operations: operationSummaries,
      };
    });
  }, [agentToolIds, availableToolsById, executions, isRemoteMcpChannel, sessionToolIds]);
}
