import { useCallback, useEffect, useMemo, useState, type MutableRefObject } from 'react';

import {
  createRuntimeApiClient,
  RuntimeApiEndpoint,
  type ComputerMetricsSnapshot,
  type ComputerMetricsToolResult,
} from '@aglit-ai/types';

import { buildMobileMcpToolCall } from '../lib/mobileMcpToolCall';
import { createMobileRemoteRuntimeRequester } from '../lib/mobileRemoteRuntimeRequest';
import { useMobileAccountDrawerStore } from '../stores/mobile-account-drawer-store';
import { useMobileAccountSettingsDrawerStore } from '../stores/mobile-account-settings-drawer-store';

type UseMobileComputerMetricsProps = {
  hasSession: boolean;
  activeRemoteDeviceId: string | null;
  activeRemoteDeviceIdRef: MutableRefObject<string | null>;
  resolveAgentTarget: (
    agentId: string,
    fallbackDeviceId: string | null
  ) => { agentId: string; baseAgentId: string; deviceId: string | null };
  rootAgentId: string;
  remoteAccessApiUrl: string;
  prepareRemoteSessionRequest: (
    body: unknown,
    options?: { encrypt?: boolean }
  ) => { headers: Record<string, string>; jsonBody: unknown };
  parseRemoteJsonResponse: <T>(response: Response) => Promise<T>;
  refreshAccessTokenSafely: () => Promise<void>;
  repairRemoteSessionAuth: (reason?: string) => Promise<boolean>;
};

type ComputerMetricsEndpointResponse = {
  success?: boolean;
  capturedAt?: string;
  system?: ComputerMetricsSnapshot['system'];
  aglit?: ComputerMetricsSnapshot['aglit'];
};

export function useMobileComputerMetrics(props: UseMobileComputerMetricsProps) {
  const {
    hasSession,
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    resolveAgentTarget,
    rootAgentId,
    remoteAccessApiUrl,
    prepareRemoteSessionRequest,
    parseRemoteJsonResponse,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
  } = props;
  const showAccountDrawer = useMobileAccountDrawerStore(state => state.showAccountDrawer);
  const setAccountSettingsDrawerState = useMobileAccountSettingsDrawerStore(
    state => state.setDrawerState
  );

  const [computerMetrics, setComputerMetrics] = useState<ComputerMetricsSnapshot | null>(null);
  const [computerMetricsLoading, setComputerMetricsLoading] = useState(false);
  const remoteAccessRootUrl = String(remoteAccessApiUrl || '').replace(
    /\/remote-access\/api\/?$/,
    ''
  );
  const remoteRuntimeClient = useMemo(
    () =>
      createRuntimeApiClient({
        baseUrl: remoteAccessRootUrl,
        context: 'remote',
      }),
    [remoteAccessRootUrl]
  );
  const remoteRequester = useMemo(
    () =>
      createMobileRemoteRuntimeRequester({
        client: remoteRuntimeClient,
        prepareRemoteSessionRequest,
        parseRemoteJsonResponse,
        refreshAccessTokenSafely,
        repairRemoteSessionAuth,
      }),
    [
      parseRemoteJsonResponse,
      prepareRemoteSessionRequest,
      refreshAccessTokenSafely,
      remoteRuntimeClient,
      repairRemoteSessionAuth,
    ]
  );

  const fetchComputerMetricsSnapshot =
    useCallback(async (): Promise<ComputerMetricsSnapshot | null> => {
      const resolvedAgent = resolveAgentTarget(rootAgentId, activeRemoteDeviceIdRef.current);
      const toolUrl = remoteRuntimeClient.url(
        RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC,
        {},
        {
          query: resolvedAgent.deviceId ? { deviceId: resolvedAgent.deviceId } : undefined,
        }
      );
      const requestPayload = {
        ...buildMobileMcpToolCall({
          toolName: 'p1_system',
          args: {
            action: 'computer_metrics',
          },
          reason: 'UI: Fetch mobile provider sidebar computer metrics snapshot',
          idPrefix: 'mobile-computer-metrics',
        }),
        context: {
          agentId: resolvedAgent.baseAgentId,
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

      const response = await remoteRequester.request(toolUrl, {
        method: 'POST',
        body: requestPayload,
        encrypt: true,
      });
      let parsedToolSnapshot: ComputerMetricsSnapshot | null = null;
      if (response.ok) {
        const payload = await parseRemoteJsonResponse<unknown>(response.clone());
        parsedToolSnapshot = parseToolResponse(payload);
      } else {
        console.warn('[computer-metrics] tool execution failed, trying fallback endpoint', {
          status: response.status,
        });
      }
      if (parsedToolSnapshot) {
        return parsedToolSnapshot;
      }
      const fallbackUrl = `${remoteAccessRootUrl}/api/users/me/computer-metrics`;
      const fallbackResponse = await remoteRequester.request(fallbackUrl, {
        method: 'GET',
      });
      if (!fallbackResponse.ok) {
        console.warn('[computer-metrics] fallback endpoint failed', {
          status: fallbackResponse.status,
        });
        return null;
      }
      const fallbackPayload = await parseRemoteJsonResponse<ComputerMetricsEndpointResponse>(
        fallbackResponse.clone()
      );
      return toSnapshot(fallbackPayload as ComputerMetricsSnapshot | ComputerMetricsToolResult);
    }, [
      activeRemoteDeviceIdRef,
      remoteAccessRootUrl,
      parseRemoteJsonResponse,
      remoteRequester,
      remoteRuntimeClient,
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
