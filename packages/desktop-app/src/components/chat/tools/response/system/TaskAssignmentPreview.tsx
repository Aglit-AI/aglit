import { GitBranch } from 'lucide-react';
import type { ToolExecutionRecord } from '@aglit-ai/types';
import type { ToolResponseProps } from '../../shared';
import { normalizeToolIdentifier } from '../../../toolIdentifiers';
import { resolveToolPreviewMetadata } from '../../../utils/toolPreview';

const record = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;
export const isTaskAssignment = (tool: ToolExecutionRecord): boolean =>
  normalizeToolIdentifier(String(tool.toolId ?? tool.toolName)) === 'p1_task' &&
  tool.arguments?.action === 'create' && typeof tool.arguments?.employee_id === 'string';
const assignmentKey = (tool: ToolExecutionRecord): string | undefined => {
  const reference = record(resolveToolPreviewMetadata(tool)?.employeeTask);
  return text(record(reference.handoff).task_id) ?? text(record(reference.delegation).employeeTaskId);
};

/** Render the original assignment execution once, never a second projected receipt. */
export function selectTaskAssignments(tools: ToolExecutionRecord[], sessionTools: ToolExecutionRecord[]) {
  const first = new Map<string, ToolExecutionRecord>();
  for (const tool of sessionTools.filter(isTaskAssignment)) {
    const key = assignmentKey(tool);
    if (!key) continue;
    if (!first.has(key) || (first.get(key)?.isError && !tool.isError)) first.set(key, tool);
  }
  const seen = new Set<string>();
  return tools.filter(tool => {
    if (!isTaskAssignment(tool)) return false;
    const key = assignmentKey(tool);
    if (!key) return false;
    if (seen.has(key) || (first.has(key) && first.get(key)?.id !== tool.id)) return false;
    seen.add(key);
    return true;
  });
}

export function TaskAssignmentPreview({ args, result, _meta, isError, response, managerName }: ToolResponseProps & { response: boolean; managerName?: string | null }) {
  const meta = _meta ?? record(record(result)._meta);
  const reference = record(meta.employeeTask);
  const handoff = record(reference.handoff);
  const manager = text(handoff.manager_name) ?? text(managerName) ?? 'Manager';
  const employee = text(handoff.employee_name) ?? text(reference.employeeDisplayName) ?? 'employee';
  const title = text(handoff.task_name) ?? text(args.name) ?? 'Task';
  const ticket = text(record(reference.manager).ticketId) ?? text(record(reference.delegation).canonicalTicketId);
  const chatPath = text(record(reference.employee).chatPath);
  const safeChatPath = chatPath && /^\/devices\/[^/]+\/workspaces\/[^/]+\/chats\/[^/?#]+$/.test(chatPath) ? chatPath : undefined;
  return <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/20 p-3 text-sm text-foreground" data-task-assignment-preview>
    <GitBranch size={16} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
    <div className="min-w-0 break-words">
      <span>{isError ? `${manager} couldn't assign ${employee}` : response ? `${manager} assigned ${employee}` : `${manager} is assigning ${employee}`}</span>
      <span> · {ticket ? `${ticket}: ` : ''}{title}</span>
      {safeChatPath && !isError ? <a href={safeChatPath} onClick={event => event.stopPropagation()} className="ml-2 underline underline-offset-2">Open task chat</a> : null}
    </div>
  </div>;
}
