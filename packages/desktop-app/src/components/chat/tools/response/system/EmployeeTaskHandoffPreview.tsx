import { memo } from 'react';
import { Bot } from 'lucide-react';
import { ToolResponseProps } from '../../shared';
import { AGENT_INPUT_CARD_CLASS_NAME, AgentInputCard } from '../../../text/ChatCard';

import type { EmployeeTaskHandoffMetadata as Handoff } from '@aglit-ai/types/tool-types';
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;

/** Render the manager's actual handoff and the employee runtime's admission receipt. */
export const EmployeeTaskHandoffPreview = memo(({ args, result, _meta, isError }: ToolResponseProps & { response: boolean }) => {
  const resultMeta = record(record(result)?._meta);
  const reference = record(_meta?.employeeTask) ?? record(resultMeta?.employeeTask);
  const handoff = record(reference?.handoff) as Handoff | null;
  const employeeName = text(handoff?.employee_name) ?? text(reference?.employeeDisplayName) ?? 'Owner pending';
  const taskName = text(handoff?.task_name) ?? text(args.name) ?? 'Task title pending';

  return (
    <div className="flex justify-start px-1 sm:px-3">
      <AgentInputCard className={AGENT_INPUT_CARD_CLASS_NAME} data-employee-task-handoff>
        <div className="mb-2 flex items-center gap-2 text-xs uppercase tracking-wide text-neutral-500">
          <Bot size={16} aria-hidden />
          <span className="font-semibold text-neutral-700">{employeeName}</span>
        </div>
        <div className="break-words text-sm">{taskName}</div>
        {isError ? <p className="mt-2 text-xs text-red-700">The handoff needs attention.</p> : null}
      </AgentInputCard>
      {/* Employee task navigation requires a backend-provided scoped destination.
          A manager-local /tasks/:id link would resolve on the wrong computer. */}
    </div>
  );
});
EmployeeTaskHandoffPreview.displayName = 'EmployeeTaskHandoffPreview';
