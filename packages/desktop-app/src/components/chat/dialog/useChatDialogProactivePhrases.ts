import { useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';

import {
  examplePhrasesToStrings,
  type ExamplePhraseWithTags,
  filterExamplePhrasesByTags,
  normalizeExamplePhraseList,
} from '@aglit-ai/types';
import { runtimeAPI } from '../../../api/runtime-api';
import { fetchSuggestedPhrases, type SuggestedPhrasesResponse } from '../../../hooks/useAgents';

type CachedProactivePhraseEntry = {
  updatedAt: number;
  phrases: Array<{ phrase: string; tags?: string[] }>;
};

const PROACTIVE_PHRASE_FETCH_DELAY_MS = 2200;
const PROACTIVE_PHRASE_CACHE_VERSION = 'v3';
const PROACTIVE_PHRASE_TARGET_COUNT = 6;
const proactivePhraseAppCache = new Map<string, CachedProactivePhraseEntry>();

const isTaskBackedSessionId = (value?: string | null): boolean =>
  typeof value === 'string' && value.trim().toLowerCase().startsWith('task-');

type UseChatDialogProactivePhrasesParams = {
  isOpen: boolean;
  autoLaunch: boolean;
  proactiveAgentModeEnabled: boolean;
  sessionApiConfig?: { buildInitSessionPath?: unknown } | null;
  examplePhraseTagFilter?: string | string[] | null;
  sessionId: string | null;
  sessionIdRef: MutableRefObject<string | null>;
  currentSession: any;
  initialSession: any;
  storeSessionKey: string | null;
  resolvedAgent: any;
  agentId: string;
};

export const useChatDialogProactivePhrases = ({
  isOpen,
  autoLaunch,
  proactiveAgentModeEnabled,
  sessionApiConfig,
  examplePhraseTagFilter,
  sessionId,
  sessionIdRef,
  currentSession,
  initialSession,
  storeSessionKey,
  resolvedAgent,
  agentId,
}: UseChatDialogProactivePhrasesParams) => {
  const [suggestedPhrases, setSuggestedPhrases] = useState<SuggestedPhrasesResponse | null>(null);
  const [proactiveExamplePhrases, setProactiveExamplePhrases] = useState<
    Array<{ phrase: string; tags?: string[] }>
  >([]);
  const [proactivePhraseOrderMode, setProactivePhraseOrderMode] = useState<'prioritize' | 'append'>(
    'append'
  );
  const proactivePhraseSessionsRequestedRef = useRef<Set<string>>(new Set());
  const proactivePhraseCacheRef =
    useRef<Map<string, CachedProactivePhraseEntry>>(proactivePhraseAppCache);
  const proactivePhraseSessionRef = useRef<string | null>(null);

  useEffect(() => {
    const targetAgentId = resolvedAgent?.id;
    if (!targetAgentId || !isOpen) {
      return;
    }
    if (
      typeof window !== 'undefined' &&
      ((window as any).__CHAT_MODE__ === 'public' ||
        /public-chats|remote-access\/user\/chat|remote-access\/public/i.test(
          window.location?.pathname ?? ''
        ))
    ) {
      return;
    }
    void fetchSuggestedPhrases(targetAgentId).then(phrases => {
      if (phrases) {
        setSuggestedPhrases(phrases);
      }
    });
  }, [resolvedAgent?.id, isOpen]);

  useEffect(() => {
    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? currentSession?.id ?? storeSessionKey;
    if (targetSessionId === proactivePhraseSessionRef.current) {
      return;
    }
    proactivePhraseSessionRef.current = targetSessionId ?? null;
  }, [currentSession?.id, sessionId, storeSessionKey, sessionIdRef]);

  useEffect(() => {
    if (isOpen) {
      return;
    }
    proactivePhraseSessionsRequestedRef.current.clear();
    proactivePhraseSessionRef.current = null;
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !proactiveAgentModeEnabled || autoLaunch) {
      return;
    }
    if (sessionApiConfig?.buildInitSessionPath) {
      return;
    }
    const rawFilterTags = Array.isArray(examplePhraseTagFilter)
      ? examplePhraseTagFilter
      : typeof examplePhraseTagFilter === 'string'
        ? [examplePhraseTagFilter]
        : [];
    const normalizedFilterTags = rawFilterTags
      .map(tag => (typeof tag === 'string' ? tag.trim().toLowerCase() : ''))
      .filter(Boolean);
    const isTaskScopedContext = normalizedFilterTags.some(tag => tag.includes('task'));
    const taskBackedSessionIds = [
      sessionIdRef.current,
      sessionId,
      currentSession?.id,
      initialSession?.id,
      storeSessionKey,
    ];
    const isTaskBackedSession =
      isTaskScopedContext ||
      currentSession?.sessionContext?.channel === 'task' ||
      initialSession?.sessionContext?.channel === 'task' ||
      taskBackedSessionIds.some(candidate => isTaskBackedSessionId(candidate));
    if (isTaskBackedSession) {
      return;
    }

    const targetSessionId =
      sessionIdRef.current ?? sessionId ?? currentSession?.id ?? storeSessionKey ?? null;
    const targetAgentId = resolvedAgent?.id ?? currentSession?.agentId ?? agentId ?? null;
    if (!targetAgentId) {
      return;
    }
    const tagKey = normalizedFilterTags.join('|') || 'all';
    const requestKey = `${PROACTIVE_PHRASE_CACHE_VERSION}::${targetSessionId ?? `new:${targetAgentId}`}::${tagKey}`;
    const agentScopedKey = `${PROACTIVE_PHRASE_CACHE_VERSION}::agent:${targetAgentId}::${tagKey}`;
    const staleExactCached = proactivePhraseCacheRef.current.get(requestKey);
    const normalizePhraseEntries = (
      preferred?: Array<{ phrase: string; tags?: string[] }> | null,
      fallback?: Array<{ phrase: string; tags?: string[] }> | null
    ): Array<{ phrase: string; tags?: string[] }> => {
      const seen = new Set<string>();
      const out: Array<{ phrase: string; tags?: string[] }> = [];
      const add = (entries?: Array<{ phrase: string; tags?: string[] }> | null) => {
        if (!entries) {
          return;
        }
        for (const entry of entries) {
          if (out.length >= PROACTIVE_PHRASE_TARGET_COUNT) {
            break;
          }
          const phrase = typeof entry?.phrase === 'string' ? entry.phrase.trim() : '';
          if (!phrase) {
            continue;
          }
          const key = phrase.toLowerCase();
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          out.push({
            phrase,
            tags: Array.isArray(entry?.tags) ? entry.tags : undefined,
          });
        }
      };
      add(preferred);
      add(fallback);
      return out.slice(0, PROACTIVE_PHRASE_TARGET_COUNT);
    };
    const resolveCachedFallbackPhrases = (): Array<{ phrase: string; tags?: string[] }> | null => {
      if (staleExactCached && staleExactCached.phrases.length > 0) {
        return normalizePhraseEntries(staleExactCached.phrases);
      }
      const requestedTagKey = normalizedFilterTags.join('|') || 'all';
      let latest: Array<{ phrase: string; tags?: string[] }> | null = null;
      let latestUpdatedAt = Number.NEGATIVE_INFINITY;
      for (const [key, value] of proactivePhraseCacheRef.current) {
        if (!value || value.phrases.length === 0) {
          continue;
        }
        if (!key.endsWith(`::${requestedTagKey}`)) {
          continue;
        }
        if (value.updatedAt > latestUpdatedAt) {
          latestUpdatedAt = value.updatedAt;
          latest = value.phrases;
        }
      }
      return normalizePhraseEntries(latest);
    };
    const cached = proactivePhraseCacheRef.current.get(requestKey);
    if (cached && cached.phrases.length > 0) {
      const normalizedCached = normalizePhraseEntries(cached.phrases);
      setProactiveExamplePhrases(normalizedCached);
      setProactivePhraseOrderMode('prioritize');
      proactivePhraseSessionsRequestedRef.current.add(requestKey);
      if (normalizedCached.length >= PROACTIVE_PHRASE_TARGET_COUNT) {
        return;
      }
    }
    const agentScopedCached = proactivePhraseCacheRef.current.get(agentScopedKey);
    if (agentScopedCached && agentScopedCached.phrases.length > 0) {
      const normalizedAgentCached = normalizePhraseEntries(agentScopedCached.phrases);
      if (normalizedAgentCached.length > 0) {
        setProactiveExamplePhrases(normalizedAgentCached);
        setProactivePhraseOrderMode('prioritize');
      }
    }
    const fallbackCachedPhrases = resolveCachedFallbackPhrases();
    if (fallbackCachedPhrases && fallbackCachedPhrases.length > 0) {
      setProactiveExamplePhrases(fallbackCachedPhrases);
      setProactivePhraseOrderMode('prioritize');
    }
    if (proactivePhraseSessionsRequestedRef.current.has(requestKey)) {
      return;
    }

    const proactivePhraseTags = Array.from(
      new Set(
        ['suggested', 'proactive', ...rawFilterTags]
          .map(tag => (typeof tag === 'string' ? tag.trim() : ''))
          .filter(Boolean)
      )
    );
    let requestStarted = false;
    let idleCallbackId: number | null = null;
    const runProactivePhraseFetch = () => {
      requestStarted = true;
      proactivePhraseSessionsRequestedRef.current.add(requestKey);
      void runtimeAPI
        .getProactiveExamplePhrases(targetSessionId, {
          agentId: targetAgentId,
          limit: PROACTIVE_PHRASE_TARGET_COUNT,
        })
        .then(response => {
          const phrases = Array.isArray(response?.phrases)
            ? response.phrases
                .map(phrase => (typeof phrase === 'string' ? phrase.trim() : ''))
                .filter((phrase): phrase is string => phrase.length > 0)
            : [];
          const generatedEntries = normalizePhraseEntries(
            phrases.map(phrase => ({
              phrase,
              tags: proactivePhraseTags,
            })),
            fallbackCachedPhrases
          );
          if (generatedEntries.length === 0) {
            if (fallbackCachedPhrases && fallbackCachedPhrases.length > 0) {
              setProactiveExamplePhrases(fallbackCachedPhrases);
              setProactivePhraseOrderMode('prioritize');
              proactivePhraseCacheRef.current.set(requestKey, {
                updatedAt: Date.now(),
                phrases: fallbackCachedPhrases,
              });
              proactivePhraseCacheRef.current.set(agentScopedKey, {
                updatedAt: Date.now(),
                phrases: fallbackCachedPhrases,
              });
            }
            return;
          }
          setProactiveExamplePhrases(generatedEntries);
          setProactivePhraseOrderMode('prioritize');
          proactivePhraseCacheRef.current.set(requestKey, {
            updatedAt: Date.now(),
            phrases: generatedEntries,
          });
          proactivePhraseCacheRef.current.set(agentScopedKey, {
            updatedAt: Date.now(),
            phrases: generatedEntries,
          });
        })
        .catch(error => {
          console.warn('[ChatDialogController] Failed to fetch proactive example phrases:', error);
          if (fallbackCachedPhrases && fallbackCachedPhrases.length > 0) {
            setProactiveExamplePhrases(fallbackCachedPhrases);
            setProactivePhraseOrderMode('prioritize');
            proactivePhraseCacheRef.current.set(requestKey, {
              updatedAt: Date.now(),
              phrases: fallbackCachedPhrases,
            });
            proactivePhraseCacheRef.current.set(agentScopedKey, {
              updatedAt: Date.now(),
              phrases: fallbackCachedPhrases,
            });
          }
        });
    };
    const timerId = window.setTimeout(() => {
      const requestIdle = (window as any).requestIdleCallback as
        | ((cb: () => void, options?: { timeout?: number }) => number)
        | undefined;
      if (typeof requestIdle === 'function') {
        idleCallbackId = requestIdle(
          () => {
            idleCallbackId = null;
            runProactivePhraseFetch();
          },
          { timeout: 600 }
        );
        return;
      }
      runProactivePhraseFetch();
    }, PROACTIVE_PHRASE_FETCH_DELAY_MS);

    return () => {
      window.clearTimeout(timerId);
      if (idleCallbackId != null) {
        const cancelIdle = (window as any).cancelIdleCallback as ((id: number) => void) | undefined;
        cancelIdle?.(idleCallbackId);
      }
      if (!requestStarted) {
        proactivePhraseSessionsRequestedRef.current.delete(requestKey);
      }
    };
  }, [
    autoLaunch,
    agentId,
    currentSession?.agentId,
    currentSession?.id,
    examplePhraseTagFilter,
    initialSession?.id,
    initialSession?.sessionContext?.channel,
    isOpen,
    proactiveAgentModeEnabled,
    currentSession?.sessionContext?.channel,
    resolvedAgent?.id,
    sessionApiConfig?.buildInitSessionPath,
    sessionId,
    sessionIdRef,
    storeSessionKey,
  ]);

  const normalizedExamplePhrases = useMemo<ExamplePhraseWithTags[]>(() => {
    const proactivePhrases = normalizeExamplePhraseList(proactiveExamplePhrases as any);
    const staticPhrases = normalizeExamplePhraseList(resolvedAgent?.examplePhrases as any);
    const fetchedSuggestedPhrases = normalizeExamplePhraseList(
      suggestedPhrases?.examplePhrases as any
    );
    const seenPhrases = new Set<string>();
    const combined: ExamplePhraseWithTags[] = [];
    for (const phrase of fetchedSuggestedPhrases) {
      const key = phrase.phrase.toLowerCase().trim();
      if (!seenPhrases.has(key)) {
        seenPhrases.add(key);
        combined.push(phrase);
      }
    }
    for (const phrase of staticPhrases) {
      const key = phrase.phrase.toLowerCase().trim();
      if (!seenPhrases.has(key)) {
        seenPhrases.add(key);
        combined.push(phrase);
      }
    }
    for (const phrase of proactivePhrases) {
      const key = phrase.phrase.toLowerCase().trim();
      if (!seenPhrases.has(key)) {
        seenPhrases.add(key);
        combined.push(phrase);
      }
    }
    return combined;
  }, [proactiveExamplePhrases, resolvedAgent?.examplePhrases, suggestedPhrases?.examplePhrases]);

  const filteredExamplePhrases = useMemo<ExamplePhraseWithTags[]>(() => {
    if (!examplePhraseTagFilter) {
      return normalizedExamplePhrases;
    }
    const filtered = filterExamplePhrasesByTags(normalizedExamplePhrases, examplePhraseTagFilter);
    return filtered.length > 0 ? filtered : normalizedExamplePhrases;
  }, [normalizedExamplePhrases, examplePhraseTagFilter]);

  const examplePhrases = useMemo(() => {
    const seen = new Set<string>();
    const selected: ExamplePhraseWithTags[] = [];
    const proactive = filteredExamplePhrases.filter(
      phrase =>
        Array.isArray(phrase.tags) &&
        phrase.tags.some(tag => typeof tag === 'string' && tag.trim().toLowerCase() === 'proactive')
    );
    const nonProactive = filteredExamplePhrases.filter(phrase => !proactive.includes(phrase));
    const unfilteredNonProactive = normalizedExamplePhrases.filter(
      phrase =>
        !(
          Array.isArray(phrase.tags) &&
          phrase.tags.some(
            tag => typeof tag === 'string' && tag.trim().toLowerCase() === 'proactive'
          )
        )
    );

    const pushUnique = (entries: ExamplePhraseWithTags[]) => {
      for (const entry of entries) {
        const key = entry.phrase.trim().toLowerCase();
        if (!key || seen.has(key)) {
          continue;
        }
        seen.add(key);
        selected.push(entry);
      }
    };

    if (proactivePhraseOrderMode === 'prioritize') {
      pushUnique(proactive);
      pushUnique(nonProactive);
    } else {
      pushUnique(nonProactive);
      pushUnique(proactive);
    }

    if (selected.length < PROACTIVE_PHRASE_TARGET_COUNT) {
      pushUnique(unfilteredNonProactive);
    }

    return examplePhrasesToStrings(selected);
  }, [filteredExamplePhrases, normalizedExamplePhrases, proactivePhraseOrderMode]);

  return {
    suggestedPhrases,
    setSuggestedPhrases,
    examplePhrases,
  };
};
