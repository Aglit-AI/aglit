import { useEffect, useRef } from 'react';
import type { SessionMessage, ToolExecutionRecord } from '@aglit-ai/types';

type SpeechEntry = { key: string; text: string };
export function getVoiceSpeechEntries(
  messages: SessionMessage[],
  tools: ToolExecutionRecord[]
): SpeechEntry[] {
  const entries: SpeechEntry[] = [];
  for (const message of messages) {
    if (
      message.role !== 'assistant' ||
      message.hidden ||
      (message.messageType !== 'message' && message.finalized !== true) ||
      !message.content.trim()
    )
      continue;
    entries.push({
      key: `reply:${message.id ?? message.toolUseId ?? String(message.timestamp)}:${message.content}`,
      text: message.content,
    });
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
    entries.push({ key: `speak:${tool.id}`, text: tool.arguments.text });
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
      seen.current = new Set(entries.map(entry => entry.key));
    } else {
      for (const entry of entries) {
        if (seen.current.has(entry.key)) continue;
        seen.current.add(entry.key);
        options.speak(entry.text);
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
