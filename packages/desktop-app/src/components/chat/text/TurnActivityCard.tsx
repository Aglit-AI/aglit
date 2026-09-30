import type { ToolExecutionRecord } from '@aglit-ai/types';

import { ToolExecutionPill, isToolExecutionHiddenFromPill } from '../shared/ToolExecutionPill';
import { isToolExecutionPendingOrExecuting } from '../shared/toolExecutionStatus';
import { resolveToolTimelineTimestamp } from '../timelineModel';
import { ChatCard, getChatCardBubbleClass } from './ChatCard';

/** Runtime feedback is not an assistant acknowledgment or a persisted message. */
export function selectTurnActivityTool(tools: ToolExecutionRecord[]): ToolExecutionRecord | null {
  const visible = tools.filter(tool => !isToolExecutionHiddenFromPill(tool));
  const pending = visible.filter(isToolExecutionPendingOrExecuting);
  return (pending.length ? pending : visible).reduce<ToolExecutionRecord | null>(
    (latest, tool) =>
      !latest || resolveToolTimelineTimestamp(tool) >= resolveToolTimelineTimestamp(latest)
        ? tool
        : latest,
    null
  );
}

export function TurnActivityCard({
  tools,
  onToolClick,
}: {
  tools: ToolExecutionRecord[];
  onToolClick: (tool: ToolExecutionRecord) => void;
}) {
  const tool = selectTurnActivityTool(tools);
  const running = tool !== null && isToolExecutionPendingOrExecuting(tool);
  return (
    <div className="pb-2">
      <ChatCard
        kind="system"
        className={getChatCardBubbleClass('thought')}
        role="status"
        aria-live="polite"
        data-turn-activity
      >
        <div className="text-xs text-neutral-500">
          {running ? 'Tool in progress' : 'Waiting for response'}
        </div>
        {tool ? (
          <div className="mt-2 flex items-center gap-2">
            {!running ? <span className="text-xs text-neutral-500">Last tool</span> : null}
            <ToolExecutionPill tool={tool} toolIndex={0} onToolClick={onToolClick} />
          </div>
        ) : null}
      </ChatCard>
    </div>
  );
}
