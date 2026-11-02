import { useEffect, useRef } from 'react';
import type { SessionMessage, ToolExecutionRecord } from '@aglit-ai/types';

export { getVoiceSpeechEntries } from '@aglit-ai/types';
import { getVoiceSpeechEntries } from '@aglit-ai/types';

/** Speaks fresh audited outcomes, never streaming thoughts or old chat history. */
export function useOAuthVoiceTimeline(options: {
  /** Active user-started voice lifecycle, including connection setup. */
  enabled: boolean;
  /** Playback readiness never establishes or replaces the history baseline. */
  ready: boolean;
  scope: string;
  messages: SessionMessage[];
  tools: ToolExecutionRecord[];
  approval?: { id: string; text: string } | null;
  /** One brief acknowledgement per waiting user turn; never queue stale fillers. */
  filler?: { id: string; text: string } | null;
  speak: (text: string) => void;
}): void {
  const seen = useRef(new Set<string>());
  const pending = useRef<string[]>([]);
  const activeScope = useRef<string | null>(null);
  useEffect(() => {
    const entries = getVoiceSpeechEntries(options.messages, options.tools);
    if (!options.enabled) {
      activeScope.current = null;
      pending.current = [];
      return;
    }
    if (activeScope.current !== options.scope) {
      activeScope.current = options.scope;
      pending.current = [];
      seen.current = new Set(entries.flatMap(entry => [entry.key, ...entry.aliases]));
    } else {
      for (const entry of entries) {
        const keys = [entry.key, ...entry.aliases];
        const alreadySpoken = keys.some(key => seen.current.has(key));
        keys.forEach(key => seen.current.add(key));
        if (!alreadySpoken) pending.current.push(entry.text);
      }
    }
    if (options.approval?.text) {
      const key = `approval:${options.approval.id}`;
      if (!seen.current.has(key)) {
        seen.current.add(key);
        pending.current.push(`Approval needed. ${options.approval.text}`);
      }
    }
    if (options.ready) {
      if (options.filler?.text && !options.approval?.text) {
        const key = `filler:${options.filler.id}`;
        if (!seen.current.has(key)) {
          seen.current.add(key);
          options.speak(options.filler.text);
        }
      }
      const queued = pending.current;
      pending.current = [];
      queued.forEach(text => options.speak(text));
    }
  }, [
    options.enabled,
    options.ready,
    options.scope,
    options.messages,
    options.tools,
    options.approval,
    options.filler,
    options.speak,
  ]);
}
