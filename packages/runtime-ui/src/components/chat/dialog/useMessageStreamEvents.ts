import { useCallback } from 'react';
import { finishChatTiming } from '../../../utils/operationsTiming';

import type { SessionMessage, ToolExecutionRecord } from '@aglit-ai/types';
import { isSameSessionMessage } from '../../../stores/dedupeSessionMessages';
import {
  ensureDate,
  insertSessionEventByTimestamp,
} from './chatDialogStateHistory';
import { stripSystemPromptPrefix } from './chatDialogStateText';

type UseMessageStreamEventsParams = any;

export const useMessageStreamEvents = (params: UseMessageStreamEventsParams) => {
  const {
    hiddenUntilUserMessageRef,
    sessionEventsRef,
    clearSlowTextFillers,
    streamingBufferRef,
    isSyntheticFillerOutput,
    syntheticFillerTextRef,
    setStreamingOutput,
    streamingThrottleRef,
    updateToolExecutionRecord,
    updateStreamingOutput,
    rebuildConversationFromEvents,
  } = params as any;

  const handleMessageStreamEvent = useCallback(
    (event: any, trackedSessionId: string): boolean => {
      if (event.type === 'text_delta') {
        if (
          hiddenUntilUserMessageRef.current[trackedSessionId] &&
          !(sessionEventsRef.current[trackedSessionId] ?? []).some(
            (item: any) => item.kind === 'message' && item.message.role === 'user'
          )
        ) {
          return true;
        }
        const delta =
          typeof event.delta === 'string'
            ? event.delta.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
            : '';
        if (delta) {
          // Stop rotation but keep the card until the buffered text is rendered.
          clearSlowTextFillers({ clearText: false });
          const currentBuffer = streamingBufferRef.current;
          if (currentBuffer && delta.startsWith(currentBuffer)) {
            streamingBufferRef.current = delta;
          } else if (currentBuffer && currentBuffer.endsWith(delta)) {
            // Ignore duplicate tail chunks.
          } else {
            streamingBufferRef.current += delta;
          }

          if (!streamingThrottleRef.current) {
            streamingThrottleRef.current = setTimeout(() => {
              const bufferedText = streamingBufferRef.current;
              if (bufferedText.trim()) {
                clearSlowTextFillers();
                if (!isSyntheticFillerOutput(bufferedText)) {
                  syntheticFillerTextRef.current = null;
                  finishChatTiming(trackedSessionId, 'healthy');
                }
                setStreamingOutput(bufferedText);
              }
              streamingThrottleRef.current = null;
            }, 80);
          }
        }
        return true;
      }

      if (event.type === 'output' || event.type === 'error_output') {
        return true;
      }

      if (event.type === 'message_added') {
        const messageSource = event.message ?? event.data;
        if (!messageSource || typeof messageSource !== 'object') return false;
        const message = messageSource as {
          id?: string;
          clientMessageId?: string;
          role?: string;
          content?: unknown;
          timestamp?: string | number;
          isReasoning?: boolean;
          messageType?: string;
          metadata?: Record<string, unknown> | null;
        };
        const rawContent = message.content;
        const rawRole = typeof message.role === 'string' ? message.role.toLowerCase() : 'assistant';
        const normalizedRole: 'assistant' | 'system' | 'user' =
          rawRole === 'user' || rawRole === 'system' ? rawRole : 'assistant';
        let normalizedContent: string;
        if (typeof message.content === 'string') {
          normalizedContent = message.content;
        } else if (message.content != null) {
          try {
            normalizedContent = JSON.stringify(message.content, null, 2);
          } catch {
            normalizedContent = String(message.content);
          }
        } else {
          normalizedContent = '';
        }

        if (Array.isArray(rawContent)) {
          rawContent.forEach(entry => {
            if (!entry || typeof entry !== 'object') {
              return;
            }
            const record = entry as Record<string, unknown>;
            if (record.type === 'tool_result' && typeof record.tool_use_id === 'string') {
              const toolResultContent = (record.content as unknown[]) ?? [];
              const textFragments: string[] = [];
              toolResultContent.forEach(fragment => {
                if (!fragment || typeof fragment !== 'object') {
                  return;
                }
                const piece = fragment as { type?: unknown; text?: unknown };
                if (typeof piece.text === 'string' && piece.text.trim().length > 0) {
                  textFragments.push(piece.text.trim());
                }
              });
              const combinedText = textFragments.join('\n');
              const lowerCombined = combinedText.toLowerCase();
              const isFailure =
                lowerCombined.includes('tool execution failed') ||
                lowerCombined.includes('timed out');
              if (isFailure) {
                updateToolExecutionRecord(trackedSessionId, record.tool_use_id, (previous: any) => {
                  const metadata = {
                    ...(previous?.metadata ?? {}),
                    providerErrorText: combinedText,
                  } as Record<string, unknown>;
                  if (lowerCombined.includes('timed out')) {
                    metadata.timedOut = true;
                  }
                  return {
                    ...(previous ?? {
                      id: record.tool_use_id as string,
                      toolName: typeof record.tool_name === 'string' ? record.tool_name : 'tool',
                      arguments: {},
                      result: null,
                      isError: true,
                      timestamp: new Date(),
                      filePath: '',
                      metadata,
                      requiresApproval: false,
                      approvalStatus: undefined,
                    }),
                    metadata,
                    isError: true,
                  } as ToolExecutionRecord;
                });
              }
            }
          });
        }
        if (normalizedRole === 'user') {
          normalizedContent = stripSystemPromptPrefix(normalizedContent);
        }
        if (!normalizedContent.trim()) {
          return false;
        }
        if (normalizedRole === 'assistant') {
          if (
            hiddenUntilUserMessageRef.current[trackedSessionId] &&
            !(sessionEventsRef.current[trackedSessionId] ?? []).some(
              (item: any) => item.kind === 'message' && item.message.role === 'user'
            )
          ) {
            return false;
          }
          clearSlowTextFillers();
          // Retire the provisional text synchronously. React may defer the state
          // updater while the queued throttle can still repaint the completed text.
          streamingBufferRef.current = '';
          if (streamingThrottleRef.current) {
            clearTimeout(streamingThrottleRef.current);
            streamingThrottleRef.current = null;
          }
          updateStreamingOutput(() => '');
        }

        const resolvedTimestamp = ensureDate(message.timestamp ?? Date.now());
        const metadataFromEvent =
          message?.metadata &&
          typeof message.metadata === 'object' &&
          !Array.isArray(message.metadata)
            ? { ...(message.metadata as Record<string, unknown>) }
            : undefined;
        const normalizedMessageType =
          message?.messageType === 'thought' || message?.messageType === 'message'
            ? message.messageType
            : message?.isReasoning
              ? 'thought'
              : undefined;
        const mergedMetadata: SessionMessage['metadata'] =
          metadataFromEvent || message?.isReasoning
            ? {
                ...(metadataFromEvent ?? {}),
                ...(message?.isReasoning ? { isReasoning: true } : {}),
              }
            : undefined;
        const explicitId = typeof message.id === 'string' ? message.id.trim() : '';
        const clientMessageId =
          typeof message.clientMessageId === 'string' ? message.clientMessageId.trim() : '';
        const newMessage: SessionMessage = {
          role: normalizedRole,
          content: normalizedContent,
          timestamp: resolvedTimestamp,
          ...(explicitId ? { id: explicitId } : {}),
          ...(clientMessageId ? { clientMessageId } : {}),
          ...(normalizedMessageType ? { messageType: normalizedMessageType } : {}),
          ...(mergedMetadata ? { metadata: mergedMetadata } : {}),
        };

        const existingEvents = sessionEventsRef.current[trackedSessionId] ?? [];
        const alreadyInEvents = existingEvents.some((eventEntry: any) => {
          if (eventEntry.kind !== 'message') return false;
          return isSameSessionMessage(eventEntry.message, newMessage);
        });

        const liveVoiceIndex = explicitId && mergedMetadata?.source === 'native_voice_transcript'
          ? existingEvents.findIndex((entry: any) => entry.kind === 'message' && entry.message.id === explicitId &&
              entry.message.role === newMessage.role &&
              entry.message.metadata?.nativeThreadId === mergedMetadata.nativeThreadId &&
              (entry.message.metadata?.nativeRealtimeSessionId === mergedMetadata.nativeRealtimeSessionId ||
                entry.message.metadata?.nativeVoicePartial === true))
          : -1;
        if (liveVoiceIndex >= 0) {
          const previous = existingEvents[liveVoiceIndex];
          if (previous.message.content !== newMessage.content ||
              previous.message.metadata?.nativeVoicePartial !== mergedMetadata?.nativeVoicePartial) {
            const next = [...existingEvents];
            next[liveVoiceIndex] = { ...previous, message: { ...previous.message, ...newMessage, timestamp: previous.message.timestamp } };
            sessionEventsRef.current[trackedSessionId] = next;
            rebuildConversationFromEvents(trackedSessionId);
          }
        } else if (!alreadyInEvents) {
          if (normalizedRole === 'assistant' && normalizedMessageType !== 'thought' &&
              mergedMetadata?.nativeVoicePartial !== true && !isSyntheticFillerOutput(normalizedContent)) {
            finishChatTiming(trackedSessionId, 'healthy');
          }
          const messageEvent: any = {
            kind: 'message' as const,
            timestamp: resolvedTimestamp,
            message: newMessage,
          };
          sessionEventsRef.current[trackedSessionId] = insertSessionEventByTimestamp(
            existingEvents,
            messageEvent
          );
          rebuildConversationFromEvents(trackedSessionId);
        }
      }

      return false;
    },
    [
      clearSlowTextFillers,
      isSyntheticFillerOutput,
      rebuildConversationFromEvents,
      setStreamingOutput,
      updateStreamingOutput,
      updateToolExecutionRecord,
    ]
  );

  return { handleMessageStreamEvent };
};
