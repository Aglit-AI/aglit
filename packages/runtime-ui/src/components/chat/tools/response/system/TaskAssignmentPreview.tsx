import type { ToolExecutionRecord } from '@aglit-ai/types';
import { ListTodo } from 'lucide-react';

import { TaskChatLink } from '../../../../tasks/TaskChatLink';
import { TaskActivityCard } from '../../../shared/TaskActivityCard';
import { normalizeToolIdentifier } from '../../../toolIdentifiers';
import { resolveToolPreviewMetadata } from '../../../utils/toolPreview';
import { extractTypedOutput, type ToolResponseProps } from '../../shared';
import { isTaskMessage } from './TaskMessagePreview';

const record = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {};
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;
const isTaskUpdate = (action: unknown): boolean =>
  action === 'update' || action === 'continue' || action === 'pause_until';
// Local creations have no employee handoff. Keep their successful audited receipt
// in the same persistent activity timeline as delegated tasks.
const localCreationTask = (tool: ToolExecutionRecord): Record<string, any> | undefined => {
  if (normalizeToolIdentifier(String(tool.toolId ?? tool.toolName)) !== 'p1_task' ||
      tool.arguments?.action !== 'create' || typeof tool.arguments?.employee_id === 'string' ||
      tool.isError) return undefined;
  const output = extractTypedOutput<Record<string, unknown>>(tool.result, resolveToolPreviewMetadata(tool));
  const task = record(output?.task);
  return output?.success === true && text(task.id) ? task : undefined;
};
export const isTaskAssignment = (tool: ToolExecutionRecord): boolean =>
  !isTaskMessage(tool) &&
  ['p1_task', 'p1_employee'].includes(
    normalizeToolIdentifier(String(tool.toolId ?? tool.toolName))
  ) &&
  (Boolean(localCreationTask(tool)) || (isTaskUpdate(tool.arguments?.action)
    ? !tool.isError && Boolean(assignmentKey(tool))
    : typeof tool.arguments?.employee_id === 'string' &&
      (tool.arguments?.action === 'create' ||
        (tool.arguments?.action === 'run' && !tool.isError && Boolean(assignmentKey(tool))))));
const assignmentKey = (tool: ToolExecutionRecord): string | undefined => {
  const metadata = resolveToolPreviewMetadata(tool);
  const reference = record(metadata?.employeeTask);
  const output = extractTypedOutput<Record<string, unknown>>(tool.result, metadata);
  const auditedTaskId = output?.success === true
    ? text(record(output.task).id) ?? text(output.taskId)
    : undefined;
  return (
    auditedTaskId ?? text(localCreationTask(tool)?.id) ??
    text(record(reference.handoff).task_id) ?? text(record(reference.delegation).employeeTaskId)
  );
};

const hasEmployeeChat = (tool: ToolExecutionRecord): boolean =>
  Boolean(text(record(record(resolveToolPreviewMetadata(tool)?.employeeTask).employee).chatPath));

/** Keep one real assignment receipt, preferring successful admission with its chat link. */
export function selectTaskAssignments(
  tools: ToolExecutionRecord[],
  sessionTools: ToolExecutionRecord[]
) {
  const first = new Map<string, ToolExecutionRecord>();
  for (const tool of sessionTools.filter(isTaskAssignment)) {
    if (isTaskUpdate(tool.arguments?.action)) continue;
    const key = assignmentKey(tool);
    if (!key) continue;
    const previous = first.get(key);
    if (
      !previous ||
      (previous.isError && !tool.isError) ||
      (!tool.isError && !hasEmployeeChat(previous) && hasEmployeeChat(tool))
    )
      first.set(key, tool);
  }
  const seen = new Set<string>();
  return tools.filter(tool => {
    if (!isTaskAssignment(tool)) return false;
    if (isTaskUpdate(tool.arguments?.action)) return true;
    const key = assignmentKey(tool);
    if (!key) return false;
    if (seen.has(key) || (first.has(key) && first.get(key)?.id !== tool.id)) return false;
    seen.add(key);
    return true;
  });
}

export function TaskAssignmentPreview({
  args,
  result,
  _meta,
  isError,
  response,
  managerName,
}: ToolResponseProps & { response: boolean; managerName?: string | null }) {
  const meta = _meta ?? record(record(result)._meta);
  const reference = record(meta.employeeTask);
  const handoff = record(reference.handoff);
  const update = isTaskUpdate(args.action);
  const operationResult = record(extractTypedOutput(result, meta) ?? record(reference.employee).result);
  const operationTask = record(operationResult.task);
  const manager = text(handoff.manager_name) ?? text(managerName) ?? 'Manager';
  const employee = text(handoff.employee_name) ?? text(reference.employeeDisplayName) ?? 'employee';
  const title = text(operationTask.name) ?? text(handoff.task_name) ?? text(args.name) ?? 'Task';
  const ticket =
    text(operationTask.ticketId) ??
    text(record(reference.manager).ticketId) ??
    text(record(reference.delegation).canonicalTicketId);
  if (args.action === 'create' && response && !isError &&
      operationResult.success === true && text(operationTask.id)) {
    const identity = [ticket, title].filter(Boolean).join(': ');
    return (
      <TaskActivityCard icon={ListTodo} navigation={meta.navigation}>
        <span>{text(managerName) ? `${text(managerName)} created task ` : 'Created task '}</span>
        {meta.navigation ? identity : <TaskChatLink task={operationTask}>{identity}</TaskChatLink>}
      </TaskActivityCard>
    );
  }
  const requestedContent =
    args.action === 'continue'
      ? (text(args.message) ?? text(args.objective))
      : args.action === 'pause_until'
        ? text(args.reason)
        : [text(args.name), text(args.description)].filter(Boolean).join(' · ');
  const stateContent = [
    text(args.status) ?? text(operationTask.status),
    text(args.priority) ?? text(operationTask.priority),
  ]
    .filter(Boolean)
    .join(' · ');
  const updateContent =
    text(requestedContent) ??
    (args.action === 'pause_until'
      ? text(
          [text(operationResult.reason), text(operationResult.condition_label)]
            .filter(Boolean)
            .join(' · ')
        )
      : undefined) ??
    text(stateContent);
  const updateIdentity = [ticket, title === 'Task' ? undefined : title].filter(Boolean).join(': ');
  return (
    <TaskActivityCard icon={ListTodo} navigation={isError ? null : meta.navigation}>
      <span>
        {update
          ? isError
            ? `${manager} couldn't update${updateIdentity ? ` ${updateIdentity}` : ' task'}`
            : response
              ? `${manager} updated${updateIdentity ? ` ${updateIdentity}` : ' task'}${
                  updateContent ? `: ${updateContent}` : ''
                }`
              : `${manager} is updating${updateIdentity ? ` ${updateIdentity}` : ' task'}${
                  updateContent ? `: ${updateContent}` : ''
                }`
          : isError
            ? `${manager} couldn't assign ${employee}`
            : response
              ? `${manager} assigned ${employee}`
              : `${manager} is assigning ${employee}`}
      </span>
      {!update ? (
        <span>
          {' '}
          · {ticket ? `${ticket}: ` : ''}
          {title}
        </span>
      ) : null}
    </TaskActivityCard>
  );
}
