import type { ToolExecutionRecord } from '@aglit-ai/types';
import { GitBranch } from 'lucide-react';

import { navigateToRemoteScopedChatSession } from '../../../../../utils/remoteScopedNavigation';
import { normalizeToolIdentifier } from '../../../toolIdentifiers';
import { resolveToolPreviewMetadata } from '../../../utils/toolPreview';
import type { ToolResponseProps } from '../../shared';

const record = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, any>) : {};
const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value.trim() : undefined;
const isTaskUpdate = (action: unknown): boolean =>
  action === 'update' || action === 'continue' || action === 'pause_until';
export const isTaskAssignment = (tool: ToolExecutionRecord): boolean =>
  ['p1_task', 'p1_employee'].includes(
    normalizeToolIdentifier(String(tool.toolId ?? tool.toolName))
  ) &&
  (isTaskUpdate(tool.arguments?.action)
    ? !tool.isError && Boolean(assignmentKey(tool))
    : typeof tool.arguments?.employee_id === 'string' &&
      (tool.arguments?.action === 'create' ||
        (tool.arguments?.action === 'run' && !tool.isError && Boolean(assignmentKey(tool)))));
const assignmentKey = (tool: ToolExecutionRecord): string | undefined => {
  const reference = record(resolveToolPreviewMetadata(tool)?.employeeTask);
  return (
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
  const operationResult = record(record(reference.employee).result ?? meta.result);
  const operationTask = record(operationResult.task);
  const manager = text(handoff.manager_name) ?? text(managerName) ?? 'Manager';
  const employee = text(handoff.employee_name) ?? text(reference.employeeDisplayName) ?? 'employee';
  const title = text(handoff.task_name) ?? text(operationTask.name) ?? text(args.name) ?? 'Task';
  const ticket =
    text(record(reference.manager).ticketId) ??
    text(record(reference.delegation).canonicalTicketId) ??
    text(operationTask.ticketId);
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
  const chatPath = text(record(reference.employee).chatPath);
  const employeeScope = record(reference.employee);
  const sessionId = text(employeeScope.sessionId);
  const agentId = text(employeeScope.agentId);
  const deviceId = text(employeeScope.deviceId);
  const workspaceId = text(employeeScope.workspaceId);
  const safeChatPath =
    chatPath && /^\/devices\/[^/]+\/workspaces\/[^/]+\/chats\/[^/?#]+$/.test(chatPath)
      ? chatPath
      : undefined;
  return (
    <div
      className="flex items-start gap-1.5 rounded border border-border/70 bg-muted/25 px-2 py-1.5 text-[10px] leading-relaxed text-foreground"
      data-task-assignment-preview
    >
      <GitBranch size={12} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 break-words">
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
        {safeChatPath && !isError ? (
          <a
            href={safeChatPath}
            onClick={event => {
              event.stopPropagation();
              if (
                event.defaultPrevented ||
                event.button !== 0 ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey ||
                !sessionId ||
                !agentId ||
                !deviceId ||
                !workspaceId
              ) {
                return;
              }
              event.preventDefault();
              navigateToRemoteScopedChatSession(sessionId, {
                agentId,
                deviceId,
                workspaceId,
                mode: 'text',
              });
            }}
            className="ml-1.5 font-medium underline underline-offset-2"
          >
            Open task chat
          </a>
        ) : null}
      </div>
    </div>
  );
}
