import type { ToolExecutionRecord } from '@aglit-ai/types';
import { resolveToolPreviewMetadata } from '../utils/toolPreview';

/** Read the same reminder text that the shared tool boundary sent to the agent. */
export function toolReminderText(tool: ToolExecutionRecord): string | null {
  const metadata = resolveToolPreviewMetadata(tool);
  const result = tool.result as { _meta?: Record<string, unknown> } | null;
  const hint = metadata?.x_aglit_ai_hint ?? result?._meta?.x_aglit_ai_hint;
  return typeof hint === 'string' && hint.trim() ? hint.trim() : null;
}

/**
 * A hint is an instruction the runtime gives the employee. It stays in the record and the
 * employee still receives it word for word; people do not read it in the chat. The one thing
 * a person should know, a failed turn, is said once in plain words.
 */
export function hintStatusForPeople(text: string): string | null {
  const hint = text.replace(/^\s*Hint:\s*/i, '');
  const update = /^A desktop update interrupted this turn\. This is automatic retry (\d+) of (\d+)/i.exec(hint);
  if (update) return `Resuming after a desktop update (${update[1]} of ${update[2]}).`;
  const retry = /^Your last turn failed with a temporary model error\b[\s\S]*?automatic retry (\d+) of (\d+)/i.exec(hint);
  if (retry) return `The model was unavailable; retrying (${retry[1]} of ${retry[2]}).`;
  if (/^Your last turn failed\b/i.test(hint)) return 'The last turn failed; continuing with the open todos.';
  return null;
}

export function AgentHintCard({ text }: { text: string }) {
  const status = hintStatusForPeople(text);
  if (!status) return null;
  return <div role="status" className="px-1 text-[11px] leading-4 text-neutral-500 sm:px-3" data-agent-hint-status>
    {status}
  </div>;
}
