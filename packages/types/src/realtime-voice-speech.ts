import type { SessionMessage, ToolExecutionRecord } from './index';

export type VoiceSpeechEntry = { key: string; aliases: string[]; text: string };
const timestampOf = (value: unknown): number | null => {
  const valueMs = new Date(value as string | Date).getTime();
  return Number.isFinite(valueMs) ? valueMs : null;
};

export function getVoiceSpeechEntries(
  messages: SessionMessage[],
  tools: ToolExecutionRecord[]
): VoiceSpeechEntry[] {
  const entries: VoiceSpeechEntry[] = [];
  const userTurns = messages
    .filter(message => message.role === 'user' && !message.hidden)
    .map(message => ({ message, timestamp: timestampOf(message.timestamp) }))
    .filter((turn): turn is { message: SessionMessage; timestamp: number } => turn.timestamp !== null)
    .sort((a, b) => a.timestamp - b.timestamp);
  const speechEntry = (key: string, text: string, timestamp: unknown): VoiceSpeechEntry => {
    const time = timestampOf(timestamp);
    const turn = time === null ? undefined : [...userTurns].reverse().find(turn => turn.timestamp <= time);
    // A final message and its Speak tool are two records of the same spoken outcome.
    // Limit the content alias to a user turn so repeated answers in later turns still play.
    const aliases = turn
      ? [`utterance:${turn.message.clientMessageId ?? turn.timestamp}:${text.replace(/\s+/g, ' ').trim()}`]
      : [];
    return { key, aliases, text };
  };
  for (const message of messages) {
    if (
      message.role !== 'assistant' ||
      message.hidden ||
      (message.messageType !== 'message' && message.finalized !== true) ||
      !message.content.trim()
    )
      continue;
    const key = message.toolUseId
      ? `speak:${message.toolUseId}`
      : `reply:${message.clientMessageId ?? message.id ?? String(message.timestamp)}`;
    entries.push(speechEntry(key, message.content, message.timestamp));
  }
  for (const tool of tools) {
    if (
      tool.toolName !== 'p1_system' ||
      tool.arguments?.action !== 'speak' ||
      tool.isError ||
      typeof tool.arguments.text !== 'string' ||
      !tool.arguments.text.trim() ||
      (tool.toolExecutionContext?.status !== 'completed' && tool.result == null)
    )
      continue;
    entries.push(speechEntry(`speak:${tool.id}`, tool.arguments.text, tool.timestamp));
  }
  return entries;
}
