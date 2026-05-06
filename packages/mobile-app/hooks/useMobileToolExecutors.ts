import { useCallback, useMemo } from 'react';
import type { ToolExecutionRequest, ToolExecutionResponse } from '@aglit-ai/types';
import {
  PUBLIC_API_ROUTE_USERS_ME_AGENT_TOOLS_EXECUTE,
  type PublicApiRoutePath,
} from '@aglit-ai/public-api-client';
import { createMobilePublicApiClient } from '../lib/publicApiClient';

export function useMobileToolExecutors(props: any) {
  const toolExecuteRoute =
    PUBLIC_API_ROUTE_USERS_ME_AGENT_TOOLS_EXECUTE as PublicApiRoutePath;
  const {
    hasSession,
    apiBaseUrl,
    buildAuthHeaders,
    refreshAccessTokenSafely,
    resolveAgentTarget,
    rootAgentId,
    activeRemoteDeviceIdRef,
    handleAccountDeleted,
  } = props;
  const publicApiClient = useMemo(
    () =>
      createMobilePublicApiClient(apiBaseUrl, {
        resolveHeaders: () => ({
          'Content-Type': 'application/json',
          ...buildAuthHeaders(),
        }),
      }),
    [apiBaseUrl, buildAuthHeaders]
  );

  const parseToolExecutionResult = useCallback(
    (payload: unknown): Record<string, unknown> | null => {
      if (!payload || typeof payload !== 'object') {
        return null;
      }
      return payload as Record<string, unknown>;
    },
    []
  );

  const normalizeStructuredToolResult = useCallback(
    (payload: Record<string, unknown>): Record<string, unknown> => {
      const toRecord = (value: unknown): Record<string, unknown> | null =>
        value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
      const parseJsonRecordString = (value: unknown): Record<string, unknown> | null => {
        if (typeof value !== 'string') {
          return null;
        }
        const trimmed = value.trim();
        if (!trimmed) {
          return null;
        }
        const candidates = [trimmed];
        const successPrefix = 'Tool execution successful:';
        if (trimmed.startsWith(successPrefix)) {
          const stripped = trimmed.slice(successPrefix.length).trim();
          if (stripped) {
            candidates.push(stripped);
          }
        }
        for (const candidate of candidates) {
          try {
            const parsed = JSON.parse(candidate);
            const parsedRecord = toRecord(parsed);
            if (parsedRecord) {
              return parsedRecord;
            }
          } catch {
            continue;
          }
        }
        return null;
      };
      const parseTextContent = (value: unknown): Record<string, unknown> | null => {
        if (!Array.isArray(value)) {
          return null;
        }
        for (const item of value) {
          const record = toRecord(item);
          if (record?.type !== 'text' || typeof record.text !== 'string') {
            continue;
          }
          const parsed = parseJsonRecordString(record.text);
          if (parsed) {
            return parsed;
          }
        }
        return null;
      };

      const resultRecord = toRecord(payload.result) ?? payload;
      const metaRecord = toRecord(resultRecord._meta);
      const metaResultRecord =
        toRecord(metaRecord?.result) ??
        parseJsonRecordString(metaRecord?.result) ??
        toRecord(toRecord(metaRecord?.structuredResponse)?.result) ??
        parseJsonRecordString(toRecord(metaRecord?.structuredResponse)?.result);
      const textRecord = parseTextContent(resultRecord.content);

      return metaResultRecord ?? metaRecord ?? textRecord ?? resultRecord;
    },
    []
  );

  const executeToolEnvelope = useCallback(
    async (
      toolName: 'p1_task' | 'p1_chat' | 'p1_agent' | 'p1_system' | 'p1_file',
      args: Record<string, unknown>,
      reason: string,
      missingSessionMessage: string,
      requestLabel: string,
      allowIsError = true
    ): Promise<Record<string, unknown>> => {
      if (!hasSession) {
        throw new Error(missingSessionMessage);
      }

      const executeOnce = async (): Promise<Response> => {
        const resolvedAgent = resolveAgentTarget(rootAgentId, activeRemoteDeviceIdRef.current);
        const requestPayload: ToolExecutionRequest = {
          jsonrpc: '2.0',
          id: `mobile-${toolName}-${Date.now().toString(36)}`,
          params: {
            name: toolName,
            arguments: {
              ...args,
              x_aglit_ai_tool_reason: reason,
            },
          },
        };
        console.log('[mobile tool execute] request', {
          route: toolExecuteRoute,
          resolvedAgentId: resolvedAgent.baseAgentId,
          remoteDeviceId: resolvedAgent.deviceId ?? null,
          toolName,
          reason,
        });
        return await publicApiClient.request(
          toolExecuteRoute,
          {
            agentId: resolvedAgent.baseAgentId,
            request: requestPayload,
            ...(resolvedAgent.deviceId ? { remoteDeviceId: resolvedAgent.deviceId } : {}),
          },
          {}
        );
      };

      let response = await executeOnce();
      if (response.status === 401) {
        await refreshAccessTokenSafely();
        response = await executeOnce();
      }

      if (!response.ok) {
        const errorPayload = await response.json().catch(() => null);
        console.warn('[mobile tool execute] non-ok response', {
          route: toolExecuteRoute,
          toolName,
          status: response.status,
          errorPayload,
        });
        const error = new Error(
          errorPayload?.message || errorPayload?.error || `${requestLabel} (${response.status})`
        ) as Error & { status?: number; body?: unknown };
        error.status = response.status;
        error.body = errorPayload;
        throw error;
      }

      const rawData = (await response.json()) as ToolExecutionResponse;
      console.log('[mobile tool execute] ok response', {
        route: toolExecuteRoute,
        toolName,
        hasError: Boolean(rawData.error),
        hasResult: Boolean(rawData.result),
      });
      if (rawData.error) {
        throw new Error(rawData.error.message || requestLabel);
      }
      const resultRecord =
        rawData.result && typeof rawData.result === 'object'
          ? (rawData.result as Record<string, unknown>)
          : null;
      if (resultRecord?.isError === true && allowIsError) {
        const detail =
          Array.isArray(resultRecord.content) &&
          typeof (resultRecord.content[0] as { text?: unknown } | undefined)?.text === 'string'
            ? ((resultRecord.content[0] as { text: string }).text ?? null)
            : null;
        throw new Error(detail || requestLabel);
      }
      const parsedResult = parseToolExecutionResult(rawData);
      if (!parsedResult) {
        throw new Error(`Invalid ${toolName} response`);
      }
      if (parsedResult.success === false || (allowIsError && parsedResult.isError === true)) {
        const detail = typeof parsedResult.error === 'string' ? parsedResult.error : null;
        throw new Error(detail || requestLabel);
      }
      return parsedResult;
    },
    [
      activeRemoteDeviceIdRef,
      apiBaseUrl,
      buildAuthHeaders,
      handleAccountDeleted,
      hasSession,
      parseToolExecutionResult,
      publicApiClient,
      refreshAccessTokenSafely,
      resolveAgentTarget,
      rootAgentId,
      toolExecuteRoute,
    ]
  );

  const executeStructuredTool = useCallback(
    async (
      toolName: 'p1_task' | 'p1_chat' | 'p1_agent' | 'p1_system',
      args: Record<string, unknown>,
      reason: string,
      missingSessionMessage: string,
      requestLabel: string,
      allowIsError = true
    ) => {
      const envelope = await executeToolEnvelope(
        toolName,
        args,
        reason,
        missingSessionMessage,
        requestLabel,
        allowIsError
      );
      return normalizeStructuredToolResult(envelope);
    },
    [executeToolEnvelope, normalizeStructuredToolResult]
  );

  const executeTaskTool = useCallback(
    async (args: Record<string, unknown>, reason: string) =>
      executeStructuredTool(
        'p1_task',
        args,
        reason,
        'Sign in to run tasks.',
        'Task action failed',
        true
      ),
    [executeStructuredTool]
  );

  const executeChatTool = useCallback(
    async (args: Record<string, unknown>, reason: string) =>
      executeStructuredTool(
        'p1_chat',
        args,
        reason,
        'Sign in to manage sessions.',
        'Chat action failed',
        true
      ),
    [executeStructuredTool]
  );

  const executeAgentTool = useCallback(
    async (args: Record<string, unknown>, reason: string) =>
      executeStructuredTool(
        'p1_agent',
        args,
        reason,
        'Sign in to load agent details.',
        'Agent action failed',
        true
      ),
    [executeStructuredTool]
  );

  const executeSystemTool = useCallback(
    async (args: Record<string, unknown>, reason: string) =>
      executeStructuredTool(
        'p1_system',
        args,
        reason,
        'Sign in to load personalization.',
        'System action failed',
        false
      ),
    [executeStructuredTool]
  );

  const executeFileTool = useCallback(
    async (args: Record<string, unknown>, reason: string) =>
      executeToolEnvelope(
        'p1_file',
        args,
        reason,
        'Sign in to load personalization.',
        'File action failed',
        true
      ),
    [executeToolEnvelope]
  );

  return {
    normalizeStructuredToolResult,
    parseToolExecutionResult,
    executeTaskTool,
    executeChatTool,
    executeAgentTool,
    executeSystemTool,
    executeFileTool,
  };
}
