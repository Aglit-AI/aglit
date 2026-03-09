import { useCallback, useEffect, useRef, useState } from 'react';

import type { HomeBackgroundPersonalization, HomePersonalization } from '@aglit-ai/types';

import {
  buildPersonalizedChatLandingSuggestionItems,
  buildRandomChatLandingSuggestionItems,
  mergeChatLandingSuggestionStreams,
  type MobileChatLandingSuggestionItem,
  type MobileChatLandingTaskItem,
} from './chatLandingSuggestions';

const MAX_CHAT_LANDING_SUGGESTION_ITEMS = 24;

type UseChatLandingSuggestionsOptions = {
  personalization: HomePersonalization | null;
  photos: HomeBackgroundPersonalization[];
  taskItems: MobileChatLandingTaskItem[];
  useWorkspaceTaskRailOnly: boolean;
  onSelectMessage: (message: string) => void;
};

export const useChatLandingSuggestions = ({
  personalization,
  photos,
  taskItems,
  useWorkspaceTaskRailOnly,
  onSelectMessage,
}: UseChatLandingSuggestionsOptions) => {
  const [suggestionItems, setSuggestionItems] = useState<MobileChatLandingSuggestionItem[]>([]);
  const suggestionBatchCounterRef = useRef(0);
  const appendingSuggestionBatchRef = useRef(false);

  const nextSuggestionBatchKey = useCallback(
    (prefix: string) =>
      `${prefix}-${Date.now().toString(36)}-${suggestionBatchCounterRef.current++}`,
    []
  );

  const buildRandomBatch = useCallback(
    (batchKey: string) =>
      buildRandomChatLandingSuggestionItems(
        {
          photos,
          taskItems,
        },
        selection => {
          onSelectMessage(selection.message);
        },
        batchKey
      ),
    [onSelectMessage, photos, taskItems]
  );

  const refreshSuggestions = useCallback(() => {
    if (useWorkspaceTaskRailOnly) {
      setSuggestionItems(
        taskItems.map(item => ({
          ...item,
          variant: 'compact' as const,
          thumbUrl: item.thumbUrl ?? item.imageUrl,
        }))
      );
      return;
    }

    const batchKey = nextSuggestionBatchKey('refresh');
    const personalizedItems = buildPersonalizedChatLandingSuggestionItems(
      {
        personalization,
        taskItems,
      },
      selection => {
        onSelectMessage(selection.message);
      },
      `${batchKey}-personalized`
    );
    const randomItems = buildRandomBatch(`${batchKey}-random`);
    setSuggestionItems(mergeChatLandingSuggestionStreams(personalizedItems, randomItems, 10));
  }, [
    buildRandomBatch,
    nextSuggestionBatchKey,
    onSelectMessage,
    personalization,
    taskItems,
    useWorkspaceTaskRailOnly,
  ]);

  useEffect(() => {
    refreshSuggestions();
  }, [refreshSuggestions]);

  const appendSuggestionBatch = useCallback(() => {
    if (useWorkspaceTaskRailOnly || appendingSuggestionBatchRef.current) {
      return;
    }
    appendingSuggestionBatchRef.current = true;

    requestAnimationFrame(() => {
      try {
        const nextBatch = buildRandomBatch(nextSuggestionBatchKey('append'));
        if (nextBatch.length === 0) {
          return;
        }
        setSuggestionItems(previous => {
          const combined = [...previous, ...nextBatch];
          return combined.length > MAX_CHAT_LANDING_SUGGESTION_ITEMS
            ? combined.slice(combined.length - MAX_CHAT_LANDING_SUGGESTION_ITEMS)
            : combined;
        });
      } finally {
        appendingSuggestionBatchRef.current = false;
      }
    });
  }, [buildRandomBatch, nextSuggestionBatchKey, useWorkspaceTaskRailOnly]);

  return {
    suggestionItems,
    appendSuggestionBatch,
    refreshSuggestions,
  };
};
