import { useCallback, useEffect, useMemo, useState, type MutableRefObject } from 'react';

import type { ComputerMetricsSnapshot, ComputerMetricsToolResult } from '@aglit-ai/types';

import { useMobileAccountDrawerStore } from '../stores/mobile-account-drawer-store';
import { useMobileAccountSettingsDrawerStore } from '../stores/mobile-account-settings-drawer-store';
import { createMobilePublicApiClient } from '../lib/publicApiClient';

type FetchRetryOptions = {
  attempts?: number;
  retryDelayMs?: number;
  onRetry?: (
    attempt: number,
    response?: Response | null | undefined,
    error?: unknown
  ) => Promise<void> | void;
};

type FetchInit = Parameters<typeof fetch>[1];
type FetchInitFactory = (() => FetchInit) | FetchInit;
type FetchWithRetry = (
  input: Parameters<typeof fetch>[0],
  init?: FetchInitFactory,
  options?: FetchRetryOptions
) => Promise<Response>;

type UseMobileComputerMetricsProps = {
  hasSession: boolean;
  activeRemoteDeviceId: string | null;
  activeRemoteDeviceIdRef: MutableRefObject<string | null>;
  resolveAgentTarget: (
    agentId: string,
    fallbackDeviceId: string | null
  ) => { agentId: string; baseAgentId: string; deviceId: string | null };
  rootAgentId: string;
  appendRemoteAccessDeviceId: (url: string, deviceIdOverride?: string | null) => string;
  remoteAccessApiUrl: string;
  buildSignedRequest: (
    method: 'POST' | 'PUT' | 'DELETE' | 'PATCH',
    body: unknown,
    options?: { encrypt?: boolean }
  ) => {
    headers: Record<string, string>;
    body: string;
  };
  refreshAccessTokenSafely: () => Promise<void>;
  decryptResponseData: (payload: unknown) => unknown;
  fetchWithRetry: FetchWithRetry;
  apiBaseUrl: string;
  buildAuthHeaders: () => Record<string, string>;
};

export function useMobileComputerMetrics(props: UseMobileComputerMetricsProps) {
  const {
    hasSession,
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    resolveAgentTarget,
    rootAgentId,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl,
    buildSignedRequest,
    refreshAccessTokenSafely,
    decryptResponseData,
    fetchWithRetry,
    apiBaseUrl,
    buildAuthHeaders,
  } = props;
  const publicApiClient = useMemo(() => createMobilePublicApiClient(apiBaseUrl), [apiBaseUrl]);
  const showAccountDrawer = useMobileAccountDrawerStore(state => state.showAccountDrawer);
  const setAccountSettingsDrawerState = useMobileAccountSettingsDrawerStore(
    state => state.setDrawerState
  );

  const [computerMetrics, setComputerMetrics] = useState<ComputerMetricsSnapshot | null>(null);
  const [computerMetricsLoading, setComputerMetricsLoading] = useState(false);

  const fetchComputerMetricsSnapshot =
    useCallback(async (): Promise<ComputerMetricsSnapshot | null> => {
      const resolvedAgent = resolveAgentTarget(rootAgentId, activeRemoteDeviceIdRef.current);
      const toolUrl = appendRemoteAccessDeviceId(
        `${remoteAccessApiUrl}/agents/${encodeURIComponent(resolvedAgent.baseAgentId)}/tools/execute`,
        resolvedAgent.deviceId
      );
      const requestPayload = {
        params: {
          name: 'p1_system',
          arguments: {
            action: 'computer_metrics',
            x_aglit_ai_tool_reason: 'UI: Fetch mobile provider sidebar computer metrics snapshot',
          },
        },
      };

      const toSnapshot = (
        result: ComputerMetricsToolResult | ComputerMetricsSnapshot | null | undefined
      ): ComputerMetricsSnapshot | null => {
        if (!result || typeof result !== 'object') {
          return null;
        }
        if (
          typeof (result as ComputerMetricsSnapshot).capturedAt === 'string' &&
          typeof (result as ComputerMetricsSnapshot).system === 'object' &&
          typeof (result as ComputerMetricsSnapshot).aglit === 'object'
        ) {
          const snapshot = result as ComputerMetricsSnapshot;
          return {
            capturedAt: snapshot.capturedAt,
            system: snapshot.system,
            aglit: snapshot.aglit,
          };
        }
        return null;
      };

      const parseToolResponse = (payload: unknown): ComputerMetricsSnapshot | null => {
        const record =
          payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
        const resultRecord =
          record?.result && typeof record.result === 'object'
            ? (record.result as Record<string, unknown>)
            : null;
        const metaRecord =
          resultRecord?._meta && typeof resultRecord._meta === 'object'
            ? (resultRecord._meta as Record<string, unknown>)
            : null;
        const metaResult = metaRecord?.result as ComputerMetricsToolResult | undefined;
        const directMeta = metaRecord as ComputerMetricsToolResult | null;
        const directResult = resultRecord as ComputerMetricsToolResult | null;

        const contentArray = Array.isArray(resultRecord?.content)
          ? (resultRecord?.content as Array<Record<string, unknown>>)
          : [];
        const firstText = contentArray.find(
          item => item && item.type === 'text' && typeof item.text === 'string'
        ) as { text?: string } | undefined;
        const fromText = (() => {
          if (!firstText?.text) {
            return null;
          }
          try {
            return JSON.parse(firstText.text) as ComputerMetricsToolResult;
          } catch {
            return null;
          }
        })();

        const candidates = [metaResult, directMeta, directResult, fromText];
        for (const candidate of candidates) {
          const snapshot = toSnapshot(
            candidate as ComputerMetricsToolResult | ComputerMetricsSnapshot
          );
          if (snapshot) {
            return snapshot;
          }
        }
        return null;
      };

      const executeOnce = async (): Promise<Response> => {
        const signedRequest = buildSignedRequest('POST', requestPayload, {
          encrypt: true,
        });
        return fetch(toolUrl, {
          method: 'POST',
          headers: signedRequest.headers,
          credentials: 'include',
          body: signedRequest.body,
        });
      };

      let response = await executeOnce();
      if (response.status === 401) {
        await refreshAccessTokenSafely();
        response = await executeOnce();
      }
      let parsedToolSnapshot: ComputerMetricsSnapshot | null = null;
      if (response.ok) {
        const raw = await response.json();
        const payload = decryptResponseData(raw);
        parsedToolSnapshot = parseToolResponse(payload);
      } else {
        console.warn('[computer-metrics] tool execution failed, trying fallback endpoint', {
          status: response.status,
        });
      }
      if (parsedToolSnapshot) {
        return parsedToolSnapshot;
      }

      const fallbackResponse = await fetchWithRetry(
        publicApiClient.resolveUrl('/users/me/computer-metrics', {}),
        () => {
          return {
            method: 'GET',
            headers: {
              'Content-Type': 'application/json',
              ...buildAuthHeaders(),
            },
            credentials: 'include',
          };
        },
        {
          attempts: 2,
          retryDelayMs: 400,
          onRetry: async (_, res) => {
            if (res?.status === 401) {
              await refreshAccessTokenSafely();
            }
          },
        }
      );
      if (!fallbackResponse.ok) {
        return null;
      }
      const fallbackPayload = (await fallbackResponse.json()) as {
        success?: boolean;
        capturedAt?: string;
        system?: ComputerMetricsSnapshot['system'];
        aglit?: ComputerMetricsSnapshot['aglit'];
      };
      if (fallbackPayload?.success !== true) {
        return null;
      }
      return toSnapshot(fallbackPayload as ComputerMetricsSnapshot);
    }, [
      activeRemoteDeviceIdRef,
      appendRemoteAccessDeviceId,
      buildAuthHeaders,
      buildSignedRequest,
      decryptResponseData,
      fetchWithRetry,
      publicApiClient,
      refreshAccessTokenSafely,
      remoteAccessApiUrl,
      resolveAgentTarget,
      rootAgentId,
    ]);

  useEffect(() => {
    let cancelled = false;
    if (!hasSession) {
      setComputerMetrics(null);
      setComputerMetricsLoading(false);
      return () => {
        cancelled = true;
      };
    }
    if (!showAccountDrawer) {
      setComputerMetricsLoading(false);
      return () => {
        cancelled = true;
      };
    }

    const refreshMetrics = async (initialLoad = false) => {
      if (initialLoad) {
        setComputerMetricsLoading(true);
      }
      try {
        const nextSnapshot = await fetchComputerMetricsSnapshot();
        if (!cancelled && nextSnapshot) {
          setComputerMetrics(nextSnapshot);
        }
      } catch {
        // Keep the last successful snapshot if a poll fails.
      } finally {
        if (initialLoad && !cancelled) {
          setComputerMetricsLoading(false);
        }
      }
    };

    void refreshMetrics(true);
    const interval = setInterval(() => {
      void refreshMetrics(false);
    }, 5000);

    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [activeRemoteDeviceId, fetchComputerMetricsSnapshot, hasSession, showAccountDrawer]);

  useEffect(() => {
    setAccountSettingsDrawerState({
      computerMetrics,
      computerMetricsLoading,
    });
  }, [computerMetrics, computerMetricsLoading, setAccountSettingsDrawerState]);

  return {
    computerMetrics,
    computerMetricsLoading,
  };
}
