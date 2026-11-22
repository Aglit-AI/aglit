import type { SessionConversation, ToolExecutionRecord } from '@aglit-ai/types';

import { isProgressMessageMetadata } from '../../../utils/chatMessageDelivery';
import { resolveToolExecutionKey } from '../toolIdentifiers';
import type { TextChatTimelineItem } from './TextChatTimeline';
import { getMessageAuthor } from './messageAuthor';
import type { ChatCardKind } from './ChatCard';

type Message = SessionConversation['messages'][number];
export type { ChatCardKind } from './ChatCard';

/** Persisted backend markers determine card semantics, never the text or attached tools. */
export function getChatCardKind(message: Message): ChatCardKind {
  if (message.role === 'user') return getMessageAuthor(message) ? 'agent-input' : 'user';
  if (message.role !== 'assistant') return 'system';
  const meta = (message.metadata ?? {}) as Record<string, unknown>;
  if (isProgressMessageMetadata(meta)) return 'progress';
  if (meta.fromRequestClarificationTool === true || meta.source === 'request_clarification')
    return 'clarification';
  if (meta.fromRespondToUserTool === true || meta.source === 'respond_to_user') return 'reply';
  if (meta.fromTodoCompletedTool === true || meta.source === 'todo_completed')
    return 'todo-completion';
  if (meta.fromSpeakTool === true || meta.fromVoiceSpeech === true || meta.source === 'speak')
    return 'speech';
  if (
    message.messageType === 'thought' ||
    meta.messageType === 'thought' ||
    meta.isReasoning === true
  )
    return 'thought';
  return 'reply';
}

export const isAgentOutputCard = (kind: ChatCardKind): boolean =>
  kind === 'reply' || kind === 'speech' || kind === 'clarification';

export const isStandaloneActivityCard = (item: TextChatTimelineItem): boolean =>
  item.type === 'agent-hint' ||
  (item.type === 'message' && getChatCardKind(item.data) === 'todo-completion');

export function keepAgentActivityTogether(items: TextChatTimelineItem[]): TextChatTimelineItem[] {
  const ordered: TextChatTimelineItem[] = [];
  let notices: TextChatTimelineItem[] = [];
  let inAgentActivity = false;
  for (const item of items) {
    if (item.type === 'agent-hint') {
      const target = inAgentActivity ? notices : ordered;
      const previous = target[target.length - 1];
      if (previous?.type !== 'agent-hint' || previous.data.reminderText !== item.data.reminderText) {
        target.push(item);
      }
      continue;
    }
    const kind = item.type === 'message' ? getChatCardKind(item.data) : null;
    const continuesAgentActivity =
      kind === 'progress' || kind === 'thought' ||
      (kind === 'reply' && Boolean(item.data.tools?.length));
    if (!continuesAgentActivity && notices.length) {
      ordered.push(...notices);
      notices = [];
    }
    ordered.push(item);
    inAgentActivity = continuesAgentActivity || kind === 'reply';
  }
  ordered.push(...notices);
  return ordered;
}

/** Spoken/output messages are causal boundaries: later thoughts stay below them. */
export function groupChatCards(
  items: TextChatTimelineItem[],
  defaultAuthorId?: string
): TextChatTimelineItem[] {
  const result: TextChatTimelineItem[] = [];
  let segment: TextChatTimelineItem[] = [];
  const flush = () => {
    if (!segment.length) return;
    const first = segment[0];
    const thoughts = segment.filter(item => getChatCardKind(item.data) === 'thought');
    const latestThought = thoughts[thoughts.length - 1];
    if (!latestThought) {
      result.push(...segment);
      segment = [];
      return;
    }
    const chain = segment.map(item => ({ ...item.data }));
    const seenTools = new Set<string>();
    const tools: ToolExecutionRecord[] = [];
    for (const entry of chain) {
      for (const tool of entry.tools ?? []) {
        const key = resolveToolExecutionKey(tool, `segment-tool-${tools.length}`);
        if (!seenTools.has(key)) {
          seenTools.add(key);
          tools.push(tool);
        }
      }
    }
    const thoughtMessage = latestThought?.data;
    result.push({
      ...first,
      data: {
        ...(thoughtMessage ?? first.data),
        id: `reasoning-${
          first.data.id ??
          (tools[0]
            ? resolveToolExecutionKey(tools[0], first.timestamp.toISOString())
            : first.timestamp.toISOString())
        }`,
        role: 'assistant',
        messageType: 'thought',
        // Synthetic reasoning cards are represented by their compact duration link.
        // Do not leak an internal expansion label into the visible chat timeline.
        content: thoughtMessage?.content || '',
        attachments: thoughtMessage?.attachments,
        metadata: {
          ...(thoughtMessage?.metadata ?? {}),
          ...(getMessageAuthor(first.data)
            ? { author: { kind: 'agent', ...getMessageAuthor(first.data) } }
            : {}),
          isReasoning: true,
          messageType: 'thought',
        },
        subtasks: Array.from(
          new Map(
            chain
              .flatMap(message => message.subtasks ?? [])
              .map(subtask => [`${subtask.childEmployeeId}:${subtask.childSessionId}`, subtask])
          ).values()
        ),
        tools,
        __assistantChain: chain,
      },
    } as TextChatTimelineItem);
    result.push(
      ...segment
        .filter(item => getChatCardKind(item.data) !== 'thought')
        .map(item => ({ ...item, data: { ...item.data, tools: [] } }))
    );
    segment = [];
  };
  for (const item of keepAgentActivityTogether(items)) {
    if (item.type !== 'message' || item.data.role !== 'assistant' || isStandaloneActivityCard(item)) {
      flush();
      result.push(item);
      continue;
    }
    if (
      segment.length &&
      (getMessageAuthor(segment[0].data)?.id ?? defaultAuthorId) !==
        (getMessageAuthor(item.data)?.id ?? defaultAuthorId)
    )
      flush();
    if (
      getChatCardKind(item.data) === 'thought' &&
      segment.some(entry => getChatCardKind(entry.data) !== 'thought')
    ) {
      flush();
    }
    segment.push(item);
  }
  flush();
  return result;
}
