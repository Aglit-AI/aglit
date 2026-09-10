import type { ToolExecutionRecord } from '@aglit-ai/types';
import type { TextChatTimelineItem } from './TextChatTimeline';
import { selectTaskAssignments } from '../tools/response/system/TaskAssignmentPreview';

/** Activity entries come from this session's real task executions, never employee history. */
export function addTaskAssignmentEntries(items: TextChatTimelineItem[], tools: ToolExecutionRecord[]): TextChatTimelineItem[] {
  const result = [...items];
  for (const tool of selectTaskAssignments(tools, tools)) {
    const timestamp = new Date(tool.timestamp);
    if (!Number.isFinite(timestamp.getTime())) continue;
    const entry: TextChatTimelineItem = { type: 'task-assignment', timestamp, data: tool };
    const next = result.findIndex(item => item.timestamp.getTime() > timestamp.getTime());
    result.splice(next < 0 ? result.length : next, 0, entry);
  }
  return result;
}
