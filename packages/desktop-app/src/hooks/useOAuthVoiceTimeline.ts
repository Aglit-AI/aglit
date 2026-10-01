import { useEffect, useRef } from 'react';
import type { SessionMessage, ToolExecutionRecord } from '@aglit-ai/types';

type SpeechEntry = { key: string; aliases: string[]; text: string };
const timestampOf = (value: unknown): number | null => {
  const valueMs = new Date(value as string | Date).getTime();
  return Number.isFinite(valueMs) ? valueMs : null;
};

export function getVoiceSpeechEntries(
  messages: SessionMessage[],
  tools: ToolExecutionRecord[]
): SpeechEntry[] {
  const entries: SpeechEntry[] = [];
  const userTurns = messages
    .filter(message => message.role === 'user' && !message.hidden)
    .map(message => ({ message, timestamp: timestampOf(message.timestamp) }))
    .filter((turn): turn is { message: SessionMessage; timestamp: number } => turn.timestamp !== null)
    .sort((a, b) => a.timestamp - b.timestamp);
  const speechEntry = (key: string, text: string, timestamp: unknown): SpeechEntry => {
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

/** Speaks fresh audited outcomes, never streaming thoughts or old chat history. */
export function useOAuthVoiceTimeline(options: {
  enabled: boolean;
  scope: string;
  messages: SessionMessage[];
  tools: ToolExecutionRecord[];
  approval?: { id: string; text: string } | null;
  speak: (text: string) => void;
}): void {
  const seen = useRef(new Set<string>());
  const activeScope = useRef<string | null>(null);
  useEffect(() => {
    const entries = getVoiceSpeechEntries(options.messages, options.tools);
    if (!options.enabled) {
      activeScope.current = null;
      return;
    }
    if (activeScope.current !== options.scope) {
      activeScope.current = options.scope;
      seen.current = new Set(entries.flatMap(entry => [entry.key, ...entry.aliases]));
    } else {
      for (const entry of entries) {
        const keys = [entry.key, ...entry.aliases];
        const alreadySpoken = keys.some(key => seen.current.has(key));
        keys.forEach(key => seen.current.add(key));
        if (!alreadySpoken) options.speak(entry.text);
      }
    }
    if (options.approval?.text) {
      const key = `approval:${options.approval.id}`;
      if (!seen.current.has(key)) {
        seen.current.add(key);
        options.speak(`Approval needed. ${options.approval.text}`);
      }
    }
  }, [
    options.enabled,
    options.scope,
    options.messages,
    options.tools,
    options.approval,
    options.speak,
  ]);
}
