import { MessageCircle } from 'lucide-react';
import { TaskActivityCard } from '../shared/TaskActivityCard';
import { extractTypedOutput } from '../tools/shared';
import { readableToolMessage, readableToolSummary } from './readable-tool-summary';

type Chat = Record<string, unknown>;
const record = (value: unknown): Chat | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Chat : null;
const records = (value: unknown): Chat[] =>
  Array.isArray(value) ? value.map(record).filter((item): item is Chat => !!item) : [];
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() ? readableToolMessage(value) : null;
const messageText = (value: unknown): string | null => {
  if (typeof value === 'string') return text(value);
  if (Array.isArray(value)) return value.map(block => {
    const item = record(block);
    return item?.type === 'text' || item?.type === 'output_text' ? text(item.text) : null;
  }).filter(Boolean).join('\n') || null;
  const message = record(value);
  return message ? messageText(message.content) ?? text(message.text) : null;
};

/** Only human-visible dialogue belongs in a compact chat preview. */
export function readLatestChatMessage(chat: Chat): string | null {
  const latest = records(chat.messages).slice().reverse().find(message =>
    message.hidden !== true && ['user', 'assistant'].includes(String(message.role)) &&
    messageText(message.content ?? message.text)
  );
  const context = record(chat.sessionContext);
  const message = (latest ? messageText(latest.content ?? latest.text) : null) ??
    messageText(chat.latestMessage ?? chat.lastMessage) ??
    text(context?.lastDialogContent) ?? text(chat.preview ?? chat.excerpt);
  return message && message.length > 280 ? message.slice(0, 280).trimEnd() + '…' : message;
}

export function ChatPreviewCard({ chat, navigation }: { chat: Chat; navigation?: unknown }) {
  const latestMessage = readLatestChatMessage(chat);
  const status = text(chat.executionStatus ?? chat.status);
  return (
    <TaskActivityCard icon={MessageCircle} navigation={navigation ?? null}>
      <p className="break-words text-[11px] font-semibold tool-preview-text">{text(chat.title) ?? 'Chat'}</p>
      <p className="mt-1 whitespace-pre-wrap break-words tool-preview-secondary">
        {latestMessage ?? 'No visible messages reported.'}
      </p>
      {status ? <p className="mt-1 tool-preview-secondary">{status.replace(/_/g, ' ')}</p> : null}
    </TaskActivityCard>
  );
}

export function ChatResultPreview({ result, metadata, isError }: {
  result?: unknown; metadata?: Record<string, unknown>; isError?: boolean;
}) {
  const data = extractTypedOutput<Chat>(result, metadata);
  if (isError || data?.success === false) return (
    <p role="alert" className="break-words text-[10px] text-destructive">
      {readableToolSummary(data) ?? readableToolSummary(result) ?? 'Chat could not be loaded.'}
    </p>
  );
  const chats = [
    ...records(data?.summaries), ...records(data?.conversations), ...records(data?.matches),
    ...records([data?.conversation ?? data?.session]),
    ...(data && Array.isArray(data.messages) ? [data] : []),
  ];
  return (
    <section aria-label="Chat results" className="w-full min-w-0 space-y-1 text-[10px] leading-[14px]">
      {chats.slice(0, 8).map((chat, index) => <ChatPreviewCard
        key={String(chat.id ?? index)} chat={chat}
        navigation={chats.length === 1 ? metadata?.navigation : undefined}
      />)}
      {!chats.length ? <p className="tool-preview-secondary">{data ? 'No chats reported.' : 'Chat details unavailable.'}</p> : null}
      {data?.hasMore === true || data?.has_more === true || chats.length > 8 ? (
        <p className="tool-preview-secondary">More chats are available in Response.</p>
      ) : null}
    </section>
  );
}
