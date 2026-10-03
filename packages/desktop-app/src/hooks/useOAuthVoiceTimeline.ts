import { useEffect, useRef } from 'react';
import type { SessionMessage, ToolExecutionRecord } from '@aglit-ai/types';

export { getVoiceSpeechEntries } from '@aglit-ai/types';
import { getVoiceSpeechEntries } from '@aglit-ai/types';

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
