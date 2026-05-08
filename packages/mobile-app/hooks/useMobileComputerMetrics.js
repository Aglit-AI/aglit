import { useCallback, useEffect, useState } from 'react';

import { RuntimeApiEndpoint, createRuntimeApiClient } from '@aglit-ai/types';

import { useMobileAccountDrawerStore } from '../stores/mobile-account-drawer-store';
import { useMobileAccountSettingsDrawerStore } from '../stores/mobile-account-settings-drawer-store';

export function useMobileComputerMetrics(props) {
  const {
    hasSession,
    activeRemoteDeviceId,
    activeRemoteDeviceIdRef,
    resolveAgentTarget,
    rootAgentId,
    remoteAccessApiUrl,
    buildSignedRequest,
    refreshAccessTokenSafely,
    decryptResponseData,
  } = props;
  const showAccountDrawer = useMobileAccountDrawerStore(state => state.showAccountDrawer);
  const setAccountSettingsDrawerState = useMobileAccountSettingsDrawerStore(
    state => state.setDrawerState
  );
  const [computerMetrics, setComputerMetrics] = useState(null);
  const [computerMetricsLoading, setComputerMetricsLoading] = useState(false);
  const remoteAccessRootUrl = String(remoteAccessApiUrl || '').replace(
    /\/remote-access\/api\/?$/,
    ''
  );
  const fetchComputerMetricsSnapshot = useCallback(async () => {
    const resolvedAgent = resolveAgentTarget(rootAgentId, activeRemoteDeviceIdRef.current);
    const remoteRuntimeClient = createRuntimeApiClient({
      baseUrl: remoteAccessRootUrl,
      context: 'remote',
    });
    const toolUrl = remoteRuntimeClient.url(
      RuntimeApiEndpoint.EXECUTE_AGENT_TOOL,
      { agentId: resolvedAgent.baseAgentId },
      {
        query: resolvedAgent.deviceId ? { deviceId: resolvedAgent.deviceId } : undefined,
      }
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
    const toSnapshot = result => {
      if (!result || typeof result !== 'object') {
        return null;
      }
      if (
        typeof result.capturedAt === 'string' &&
        typeof result.system === 'object' &&
        typeof result.aglit === 'object'
      ) {
        const snapshot = result;
        return {
          capturedAt: snapshot.capturedAt,
          system: snapshot.system,
          aglit: snapshot.aglit,
        };
      }
      return null;
    };
    const parseToolResponse = payload => {
      const record = payload && typeof payload === 'object' ? payload : null;
      const resultRecord =
        record?.result && typeof record.result === 'object' ? record.result : null;
      const metaRecord =
        resultRecord?._meta && typeof resultRecord._meta === 'object' ? resultRecord._meta : null;
      const metaResult = metaRecord?.result;
      const directMeta = metaRecord;
      const directResult = resultRecord;
      const contentArray = Array.isArray(resultRecord?.content) ? resultRecord?.content : [];
      const firstText = contentArray.find(
        item => item && item.type === 'text' && typeof item.text === 'string'
      );
      const fromText = (() => {
        if (!firstText?.text) {
          return null;
        }
        try {
          return JSON.parse(firstText.text);
        } catch {
          return null;
        }
      })();
      const candidates = [metaResult, directMeta, directResult, fromText];
      for (const candidate of candidates) {
        const snapshot = toSnapshot(candidate);
        if (snapshot) {
          return snapshot;
        }
      }
      return null;
    };
    const executeOnce = async () => {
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
    let parsedToolSnapshot = null;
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
    return null;
  }, [
    activeRemoteDeviceIdRef,
    buildSignedRequest,
    decryptResponseData,
    refreshAccessTokenSafely,
    remoteAccessRootUrl,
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
