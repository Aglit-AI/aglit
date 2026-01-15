/**
 * Speech queue hook for managing TTS playback priority
 * Extracted from VoiceChatContainer.tsx to reduce file size.
 *
 * This hook manages a priority queue of speech items and processes them
 * sequentially via the p1_avatar tool.
 */

import { executeTool } from '@/hooks/useToolsAPI';
import { useCallback, useEffect, useRef, useState } from 'react';

// ==================== Types ====================

/** Speech priority scores - higher = speak first */
export type SpeechPriority = 'intro' | 'ack' | 'tool' | 'thought';

/** Speech item in the queue */
export type SpeechItem = {
  text: string;
  priority: SpeechPriority;
  id: string
};

/** Animation marker from TTS response - synced with speech */
export interface TTSAnimation {
  name: string;
  time: number;
  loop?: boolean;
  duration?: number;
}

/** Result from p1_avatar speak action */
export interface SpeakResult {
  audioPath?: string;
  streamed?: boolean;
  animations?: TTSAnimation[];
  text?: string; // Processed text with variables substituted
}

/** Options for the speech queue hook */
export interface UseSpeechQueueOptions {
  /** Agent ID for tool execution */
  agentId?: string;
  /** Session ID for the chat */
  sessionId: string | null;
  /** Voice session ID for TTS streaming */
  voiceSessionId?: string;
  /** Whether to disable speech queue (when voice server handles TTS) */
  disabled?: boolean;
  /** Callback when dialog text should be updated */
  onDialogTextChange?: (text: string) => void;
  /** Callback to play TTS audio from file path */
  onPlayTTS?: (audioPath: string) => Promise<void>;
  /** Animation scheduler callback (should be deduped) */
  onScheduleAnimation?: (
    name: string,
    delayMs: number,
    durationMs?: number,
    isLoop?: boolean
  ) => void;
  /** Callback when intro playback state changes */
  onIntroPlayingChange?: (isPlaying: boolean) => void;
}

// ==================== Priority Score ====================

function getPriorityScore(priority: SpeechPriority): number {
  switch (priority) {
    case 'intro':
      return 100; // Introduction phrases
    case 'ack':
      return 90; // Quick acknowledgments ("On it!", "Got it!")
    case 'tool':
      return 50; // Tool reason announcements
    case 'thought':
      return 10; // LLM streaming text (lowest)
    default:
      return 0;
  }
}

// ==================== Hook ====================

export function useSpeechQueue(options: UseSpeechQueueOptions) {
  const {
    agentId,
    sessionId,
    voiceSessionId,
    disabled = false,
    onDialogTextChange,
    onPlayTTS,
    onScheduleAnimation,
    onIntroPlayingChange,
  } = options;

  const [speechQueue, setSpeechQueue] = useState<SpeechItem[]>([]);
  const isProcessingSpeechRef = useRef(false);
  const [isPlayingIntro, setIsPlayingIntro] = useState(false);

  // Store the latest onPlayTTS callback for use inside async processor
  const onPlayTTSRef = useRef(onPlayTTS);
  useEffect(() => {
    onPlayTTSRef.current = onPlayTTS;
  }, [onPlayTTS]);

  // Queue speech callback
  const queueSpeech = useCallback((text: string, priority: SpeechPriority) => {
    const trimmed = text?.trim();
    if (!trimmed) return;
    setSpeechQueue(prev => [...prev, { text: trimmed, priority, id: crypto.randomUUID() }]);
  }, []);

  // Clear the queue
  const clearQueue = useCallback(() => {
    setSpeechQueue([]);
    isProcessingSpeechRef.current = false;
  }, []);

  // Speech queue processor
  useEffect(() => {
    if (disabled) return;

    const playTTS = onPlayTTS;
    console.log(
      `[SpeechQueue] Check: queue=${speechQueue.length} processing=${isProcessingSpeechRef.current} agentId=${!!agentId} playTTS=${!!playTTS}`
    );

    if (speechQueue.length === 0) return;
    if (isProcessingSpeechRef.current) return;
    if (!agentId || !playTTS) {
      console.log('[SpeechQueue] Waiting for:', !agentId ? 'agentId' : 'playTTS');
      return;
    }

    isProcessingSpeechRef.current = true;

    // Pick highest priority item (not FIFO!)
    const current = speechQueue.reduce((highest, item) =>
      getPriorityScore(item.priority) > getPriorityScore(highest.priority) ? item : highest
    );

    console.log('[SpeechQueue] Processing:', current.priority, '-', current.text.slice(0, 30));

    // Track intro playback for greeting animation
    if (current.priority === 'intro') {
      setIsPlayingIntro(true);
      onIntroPlayingChange?.(true);
    }

    // Update dialog to show what's being spoken
    onDialogTextChange?.(current.text);

    void (async () => {
      try {
        const result = await executeTool({
          toolName: 'p1_avatar',
          args: {
            action: 'speak',
            text: current.text,
            use_cached: current.priority === 'intro' || current.priority === 'ack',
          },
          x_aglit_tool_reason: `UI: Speak ${current.priority}`,
          agentId,
          sessionId: voiceSessionId ?? sessionId ?? undefined,
        });

        if (result.success) {
          const data = result.data as SpeakResult | undefined;
          const audioPath = data?.audioPath;

          // Update dialog with processed text (variables substituted)
          if (data?.text) {
            onDialogTextChange?.(data.text);
          }

          // Schedule animations from TTS markers (e.g., ${action:wave}, ${action:nod:loop})
          if (data?.animations && data.animations.length > 0 && onScheduleAnimation) {
            console.log('[SpeechQueue] Scheduling animations:', data.animations);
            for (const anim of data.animations) {
              onScheduleAnimation(
                anim.name,
                anim.time * 1000,
                anim.duration ? anim.duration * 1000 : undefined,
                anim.loop
              );
            }
          }

          // Skip if already streamed via WebSocket
          if (audioPath && audioPath !== 'streamed' && !data?.streamed) {
            console.log('[SpeechQueue] Playing audio from file');
            await onPlayTTSRef.current?.(audioPath);
          } else if (data?.streamed) {
            console.log('[SpeechQueue] Audio already played via WebSocket');
          }
        } else {
          console.error('[SpeechQueue] TTS failed:', result.error);
        }
      } catch (err) {
        console.error('[SpeechQueue] Speech error:', err);
      } finally {
        // Remove the processed item by ID
        setSpeechQueue(prev => prev.filter(item => item.id !== current.id));
        isProcessingSpeechRef.current = false;
      }
    })();
  }, [
    speechQueue,
    agentId,
    sessionId,
    voiceSessionId,
    disabled,
    onDialogTextChange,
    onPlayTTS,
    onScheduleAnimation,
    onIntroPlayingChange,
  ]);

  return {
    speechQueue,
    queueSpeech,
    clearQueue,
    isPlayingIntro,
    setIsPlayingIntro,
    isProcessing: isProcessingSpeechRef.current,
  };
}

// ==================== User Message Queue ====================

/** User message item for the message queue */
export type UserMessageItem = {
  id: string;
  text: string;
  timestamp: number;
  fading: boolean
};

/** Message display and fade duration constants */
export const MESSAGE_DISPLAY_MS = 5000; // Show for 5 seconds
export const MESSAGE_FADE_MS = 1000; // Fade out over 1 second

/** Hook for managing user message queue with fade-out */
export function useUserMessageQueue() {
  const [queue, setQueue] = useState<UserMessageItem[]>([]);

  const addMessage = useCallback((text: string) => {
    const trimmed = text?.trim();
    if (!trimmed) return;

    const newMessage: UserMessageItem = {
      id: crypto.randomUUID(),
      text: trimmed,
      timestamp: Date.now(),
      fading: false,
    };
    setQueue(prev => [...prev, newMessage]);
  }, []);

  // Timer to manage message fading and removal
  useEffect(() => {
    if (queue.length === 0) return;

    const interval = setInterval(() => {
      const now = Date.now();
      setQueue(prev =>
        prev
          .map(msg => {
            const age = now - msg.timestamp;
            // Start fading after MESSAGE_DISPLAY_MS
            if (age >= MESSAGE_DISPLAY_MS && !msg.fading) {
              return { ...msg, fading: true };
            }
            return msg;
          })
          // Remove messages that have finished fading
          .filter(msg => {
            const age = now - msg.timestamp;
            return age < MESSAGE_DISPLAY_MS + MESSAGE_FADE_MS;
          })
      );
    }, 100);

    return () => clearInterval(interval);
  }, [queue.length]);

  const clearQueue = useCallback(() => {
    setQueue([]);
  }, []);

  return {
    queue,
    addMessage,
    clearQueue,
    hasMessages: queue.length > 0,
  };
}

// ==================== Speaker Utilities ====================

/** Speaker colors for different speakers in diarization */
export const SPEAKER_COLORS = [
  { bg: 'bg-blue-500/20', text: 'text-blue-400', border: 'border-blue-500/30' },
  { bg: 'bg-green-500/20', text: 'text-green-400', border: 'border-green-500/30' },
  { bg: 'bg-purple-500/20', text: 'text-purple-400', border: 'border-purple-500/30' },
  { bg: 'bg-amber-500/20', text: 'text-amber-400', border: 'border-amber-500/30' },
  { bg: 'bg-pink-500/20', text: 'text-pink-400', border: 'border-pink-500/30' },
  { bg: 'bg-cyan-500/20', text: 'text-cyan-400', border: 'border-cyan-500/30' },
] as const;

/** Get a consistent color for a speaker ID */
export function getSpeakerColor(speakerId: string): (typeof SPEAKER_COLORS)[number] {
  // Extract number from "SPEAKER_00" format
  const match = speakerId.match(/(\d+)$/);
  const index = match ? parseInt(match[1], 10) : 0;
  return SPEAKER_COLORS[index % SPEAKER_COLORS.length];
}

/** Format speaker label for display */
export function formatSpeakerLabel(speakerId: string): string {
  // Convert "SPEAKER_00" to "User 1"
  const match = speakerId.match(/(\d+)$/);
  if (match) {
    return `User ${parseInt(match[1], 10) + 1}`;
  }
  return speakerId;
}

// ==================== Intro Tracking ====================

// Module-level tracking for intro phrases to persist across HMR and component remounts
// Key format: `${agentId}:${sessionId}` - tracks if intro was queued for this agent/session
// For lazy sessions (no sessionId yet), we use a unique mount ID to allow intros on each new dialog open
const introQueuedForSession = new Map<string, boolean>();
let mountIdCounter = 0;

export function generateMountId(): string {
  return `${++mountIdCounter}`;
}

export function trackIntroQueued(agentId: string, sessionId: string | null, mountId: string): void {
  // When we have a real sessionId, use that; otherwise use mountId for lazy sessions
  const key = sessionId ? `${agentId}:${sessionId}` : `${agentId}:mount:${mountId}`;
  introQueuedForSession.set(key, true);
}

export function wasIntroQueued(agentId: string, sessionId: string | null, mountId: string): boolean {
  // Check both the session key and the mount key (for lazy session that gets upgraded)
  const sessionKey = sessionId ? `${agentId}:${sessionId}` : null;
  const mountKey = `${agentId}:mount:${mountId}`;
  return (
    (sessionKey !== null && introQueuedForSession.has(sessionKey)) ||
    introQueuedForSession.has(mountKey)
  );
}

// ==================== Filler Phrases ====================

/** Short filler phrases for immediate feedback */
export const SHORT_FILLERS = [
  'Hmm, let me think...',
  'Okay, one moment...',
  'Alright, let me check...',
  'Sure, give me a sec...',
  'Let me see...',
] as const;

/** Longer filler phrases for more natural conversation */
export const LONGER_FILLERS = [
  'Okay, give me just a moment to think about that...',
  'Let me look into that for you...',
  'Hmm, let me figure this out...',
  'Alright, working on it...',
  'One moment while I check...',
] as const;

/** Get a random filler phrase (70% short, 30% long) */
export function getRandomFillerPhrase(): string {
  const useShort = Math.random() < 0.7;
  const pool = useShort ? SHORT_FILLERS : LONGER_FILLERS;
  return pool[Math.floor(Math.random() * pool.length)];
}

/** Get a random filler phrase from agent config, with fallback */
export function getAgentFillerPhrase(fillerPhrases?: string[]): string {
  if (fillerPhrases && fillerPhrases.length > 0) {
    return fillerPhrases[Math.floor(Math.random() * fillerPhrases.length)];
  }
  return getRandomFillerPhrase();
}
