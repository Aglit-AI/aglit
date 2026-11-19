import { Lightbulb } from 'lucide-react';
import type { ToolExecutionRecord } from '@aglit-ai/types';
import { resolveToolPreviewMetadata } from '../utils/toolPreview';
import { TaskActivityCard } from '../shared/TaskActivityCard';

/** Read the same reminder text that the shared tool boundary sent to the agent. */
export function toolReminderText(tool: ToolExecutionRecord): string | null {
  const metadata = resolveToolPreviewMetadata(tool);
  const result = tool.result as { _meta?: Record<string, unknown> } | null;
  const hint = metadata?.x_aglit_ai_hint ?? result?._meta?.x_aglit_ai_hint;
  return typeof hint === 'string' && hint.trim() ? hint.trim() : null;
}

export function AgentHintCard({ text }: { text: string }) {
  return <aside aria-label="Hint" className="px-1 sm:px-3" data-agent-hint-card>
    <TaskActivityCard icon={Lightbulb} navigation={null}>
      <p className="truncate" title={text}><strong className="text-[11px] font-semibold">Hint:</strong>{' '}{text.replace(/^\s*Hint:\s*/i, '')}</p>
    </TaskActivityCard>
  </aside>;
}
