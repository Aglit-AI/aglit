import { useCallback, useMemo, type MutableRefObject } from 'react';
import {
  createRuntimeApiClient,
  RuntimeApiEndpoint,
  type ToolExecutionRequest,
  type ToolExecutionResponse,
} from '@aglit-ai/types';
import { createMobileRemoteRuntimeRequester } from '../lib/mobileRemoteRuntimeRequest';

type RemoteSessionRequest = {
  headers: Record<string, string>;
  jsonBody: unknown;
};

type ResolvedAgentTarget = {
  agentId: string;
  baseAgentId: string;
  deviceId: string | null;
};

type MobileToolName = 'p1_task' | 'p1_chat' | 'p1_agent' | 'p1_system' | 'p1_file';

type UseMobileToolExecutorsProps = {
  hasSession: boolean;
  remoteAccessApiUrl: string;
  prepareRemoteSessionRequest: (
    body: unknown,
    options?: { encrypt?: boolean }
  ) => RemoteSessionRequest;
  refreshAccessTokenSafely: () => Promise<void>;
  repairRemoteSessionAuth: (reason?: string) => Promise<boolean>;
  resolveAgentTarget: (agentId: string, fallbackDeviceId: string | null) => ResolvedAgentTarget;
  rootAgentId: string;
  activeRemoteDeviceIdRef: MutableRefObject<string | null>;
};

const toTrimmedString = (value: unknown): string | null => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
};

export function useMobileToolExecutors(props: UseMobileToolExecutorsProps) {
  const {
    hasSession,
    remoteAccessApiUrl,
    prepareRemoteSessionRequest,
    refreshAccessTokenSafely,
    repairRemoteSessionAuth,
    resolveAgentTarget,
    rootAgentId,
    activeRemoteDeviceIdRef,
  } = props;
  const remoteAccessRootUrl = useMemo(
    () => String(remoteAccessApiUrl || '').replace(/\/remote-access\/api\/?$/, ''),
    [remoteAccessApiUrl]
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
        parseRemoteJsonResponse: async <T>(response: Response) => (await response.json()) as T,
        refreshAccessTokenSafely,
        repairRemoteSessionAuth,
      }),
    [
      prepareRemoteSessionRequest,
      refreshAccessTokenSafely,
      remoteRuntimeClient,
      repairRemoteSessionAuth,
    ]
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
      toolName: MobileToolName,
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
        const workspaceId = toTrimmedString(args.workspaceId);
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
        const query: Record<string, string> = {};
        if (resolvedAgent.deviceId) {
          query.deviceId = resolvedAgent.deviceId;
        }
        if (workspaceId) {
          query.workspaceId = workspaceId;
        }
        const url = remoteRuntimeClient.url(
          RuntimeApiEndpoint.EXECUTE_AGENT_TOOL,
          { agentId: resolvedAgent.baseAgentId },
          {
            query: Object.keys(query).length > 0 ? query : undefined,
          }
        );
        return remoteRequester.request(url, {
          method: 'POST',
          body: requestPayload,
          encrypt: true,
          extraHeaders: workspaceId ? { 'x-aglit-workspace-id': workspaceId } : undefined,
        });
      };

      const response = await executeOnce();

      if (!response.ok) {
        const errorPayload = await response.json().catch(() => null);
        const error = new Error(
          errorPayload?.message || errorPayload?.error || `${requestLabel} (${response.status})`
        ) as Error & { status?: number; body?: unknown };
        error.status = response.status;
        error.body = errorPayload;
        throw error;
      }

      const rawData = (await response.json()) as ToolExecutionResponse;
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
      hasSession,
      parseToolExecutionResult,
      remoteRequester,
      remoteRuntimeClient,
      resolveAgentTarget,
      rootAgentId,
    ]
  );

  const executeStructuredTool = useCallback(
    async (
      toolName: Exclude<MobileToolName, 'p1_file'>,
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
