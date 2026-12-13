import type { ToolExecutionRecord } from '@aglit-ai/types';

import { resolveToolTimelineTimestamp } from '../timelineModel';
import { resolveToolExecutionKey } from '../toolIdentifiers';
import { selectTaskAssignments } from '../tools/response/system/TaskAssignmentPreview';
import { hasTaskMessageReceipt, isTaskMessage } from '../tools/response/system/TaskMessagePreview';
import { resolveToolPreviewMetadata } from '../utils/toolPreview';
import { resolveToolReason } from '../utils/toolReason';
import type { TextChatTimelineItem } from './TextChatTimeline';
import { isWaitPreviewExecution } from './WaitPreviewBadge';

/** Activity entries come from this session's real task executions, never employee history. */
export function addTaskAssignmentEntries(
  items: TextChatTimelineItem[],
  tools: ToolExecutionRecord[]
): TextChatTimelineItem[] {
  const assignments = selectTaskAssignments(tools, tools);
  const seenMessages = new Set<string>();
  const receipts = new Map<string, ToolExecutionRecord>();
  const persistedMessageIds = new Set(
    items.flatMap(item =>
      item.type === 'message' &&
      item.data.metadata?.source === 'task_message' &&
      item.data.toolUseId
        ? [item.data.toolUseId]
        : []
    )
  );
  const messages = tools.filter(tool => {
    if (!isTaskMessage(tool)) return false;
    if (persistedMessageIds.has(tool.id)) {
      if (!tool.isError) receipts.set(tool.id, tool);
      return false;
    }
    const key = resolveToolExecutionKey(tool, 'task-message');
    if (seenMessages.has(key)) return false;
    seenMessages.add(key);
    return true;
  });
  const assignmentTimes = assignments
    .concat(messages)
    .map(tool => new Date(tool.timestamp).getTime())
    .filter(Number.isFinite);
  // Detached tools can be attached to an older thought in the same user turn.
  // Move each real wait following a task receipt to its own causal section.
  const waits = tools.filter(
    tool =>
      isWaitPreviewExecution(tool) &&
      assignmentTimes.some(timestamp => timestamp < resolveToolTimelineTimestamp(tool))
  );
  const waitKeys = new Set(waits.map(tool => resolveToolExecutionKey(tool, 'wait')));
  const result = items.map(item => {
    if (item.type === 'message' && item.data.metadata?.source === 'task_message' &&
        item.data.toolUseId && !hasTaskMessageReceipt(item.data.metadata.taskMessage)) {
      const tool = receipts.get(item.data.toolUseId);
      if (tool && tool.sessionId === item.data.sessionId) {
        const taskMessage = resolveToolPreviewMetadata(tool)?.taskMessage;
        item = { ...item, data: { ...item.data, metadata: { ...item.data.metadata, taskMessage } } };
      }
    }
    return (
    item.type !== 'message' || !item.data.tools?.length
      ? item
      : {
          ...item,
          data: {
            ...item.data,
            tools: item.data.tools.filter(
              (tool: ToolExecutionRecord) => !waitKeys.has(resolveToolExecutionKey(tool, 'wait'))
            ),
          },
        }
    );
  });
  const insert = (entry: TextChatTimelineItem) => {
    const next = result.findIndex(item => item.timestamp.getTime() > entry.timestamp.getTime());
    result.splice(next < 0 ? result.length : next, 0, entry);
  };
  for (const tool of assignments) {
    const timestamp = new Date(tool.timestamp);
    if (!Number.isFinite(timestamp.getTime())) continue;
    const entry: TextChatTimelineItem = {
      type: 'task-assignment',
      timestamp,
      data: tool,
    };
    insert(entry);
  }
  for (const tool of messages) {
    const timestamp = new Date(tool.timestamp);
    if (!Number.isFinite(timestamp.getTime())) continue;
    insert({ type: 'task-message', timestamp, data: tool });
  }
  for (const tool of waits) {
    const timestamp = new Date(resolveToolTimelineTimestamp(tool));
    if (!Number.isFinite(timestamp.getTime())) continue;
    insert({
      type: 'message',
      timestamp,
      data: {
        id: `wait:${resolveToolExecutionKey(tool, 'wait')}`,
        role: 'assistant',
        content: resolveToolReason(tool) ?? '',
        timestamp,
        messageType: 'thought',
        metadata: {
          source: 'wait_tool',
          ...(tool.metadata?.author ? { author: tool.metadata.author } : {}),
        },
        tools: [tool],
      },
    });
  }
  return result;
}
