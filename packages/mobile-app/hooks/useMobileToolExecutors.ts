import { useCallback, useMemo, type MutableRefObject } from 'react';
import {
  createRuntimeApiClient,
  RuntimeApiEndpoint,
  type InitSessionResponse,
  type ToolInput,
  type ToolExecutionResponse,
  type TypedToolExecutionRequest,
  type TypedToolId,
} from '@aglit-ai/types';
import { buildMobileMcpToolCall } from '../lib/mobileMcpToolCall';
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

export type MobileToolArgs<TToolName extends TypedToolId> = ToolInput<TToolName> &
  Record<string, unknown>;
export type MobileToolExecutor<TToolName extends TypedToolId> = (
  args: MobileToolArgs<TToolName>,
  reason: string
) => Promise<Record<string, unknown>>;

type UseMobileToolExecutorsProps = {
  hasSession: boolean;
  remoteAccessApiUrl: string;
  prepareRemoteSessionRequest: (
    body: unknown,
    options?: { encrypt?: boolean }
  ) => RemoteSessionRequest;
  parseRemoteJsonResponse: <T>(response: Response) => Promise<T>;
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
    parseRemoteJsonResponse,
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
        parseRemoteJsonResponse,
        refreshAccessTokenSafely,
        repairRemoteSessionAuth,
      }),
    [
      prepareRemoteSessionRequest,
      parseRemoteJsonResponse,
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
    async <TToolName extends TypedToolId>(
      toolName: TToolName,
      args: MobileToolArgs<TToolName>,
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
        const sessionId =
          toTrimmedString(args.sessionId) ?? toTrimmedString(args.conversationSessionId);
        const terminalSessionId = toTrimmedString(args.terminalSessionId);
        const userInitiated =
          typeof args.__userInitiated === 'boolean' ? args.__userInitiated : true;
        const source = toTrimmedString(args.source) ?? 'user';
        const hiddenFromConversation =
          typeof args.hiddenFromConversation === 'boolean'
            ? args.hiddenFromConversation
            : true;
        const userHidden = typeof args.userHidden === 'boolean' ? args.userHidden : true;
        const requestPayload: TypedToolExecutionRequest<TToolName> = buildMobileMcpToolCall({
          toolName,
          args,
          reason,
          idPrefix: `mobile-${toolName}`,
        });
        const requestPayloadWithContext: TypedToolExecutionRequest<TToolName> = {
          ...requestPayload,
          params: {
            ...requestPayload.params,
            arguments: {
              ...((requestPayload.params.arguments as Record<string, unknown>) || {}),
              __userInitiated: userInitiated,
              ...(terminalSessionId ? { terminalSessionId } : {}),
            },
          },
          context: {
            ...requestPayload.context,
            agentId: resolvedAgent.baseAgentId,
            ...(sessionId ? { sessionId } : {}),
            userHidden,
          },
          _meta: {
            ...((requestPayload as Record<string, unknown>)._meta as
              | Record<string, unknown>
              | undefined),
            ...(sessionId ? { sessionId, conversationSessionId: sessionId } : {}),
            stream: false,
            source,
            hiddenFromConversation,
            ...(terminalSessionId ? { terminalSessionId } : {}),
          },
          ...(args.profiles ? { profiles: args.profiles } : {}),
        } as unknown as TypedToolExecutionRequest<TToolName>;
        const query: Record<string, string> = {
          agentId: resolvedAgent.baseAgentId,
        };
        if (resolvedAgent.deviceId) {
          query.deviceId = resolvedAgent.deviceId;
        }
        if (workspaceId) {
          query.workspaceId = workspaceId;
        }
        const url = remoteRuntimeClient.url(
          RuntimeApiEndpoint.EXECUTE_TOOL_PUBLIC,
          {},
          {
            query: Object.keys(query).length > 0 ? query : undefined,
          }
        );
        return remoteRequester.request(url, {
          method: 'POST',
          body: requestPayloadWithContext,
          encrypt: true,
          extraHeaders: workspaceId ? { 'x-aglit-workspace-id': workspaceId } : undefined,
        });
      };

      const response = await executeOnce();

      if (!response.ok) {
        const errorPayload = await parseRemoteJsonResponse<Record<string, unknown> | null>(
          response.clone()
        ).catch(() => null);
        const error = new Error(
          (typeof errorPayload?.message === 'string' ? errorPayload.message : null) ||
            (typeof errorPayload?.error === 'string' ? errorPayload.error : null) ||
            `${requestLabel} (${response.status})`
        ) as Error & { status?: number; body?: unknown };
        error.status = response.status;
        error.body = errorPayload;
        throw error;
      }

      const rawData = await parseRemoteJsonResponse<ToolExecutionResponse>(response.clone());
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
      parseRemoteJsonResponse,
      remoteRequester,
      remoteRuntimeClient,
      resolveAgentTarget,
      rootAgentId,
    ]
  );

  const executeStructuredTool = useCallback(
    async <TToolName extends TypedToolId>(
      toolName: TToolName,
      args: MobileToolArgs<TToolName>,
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
    async (args: MobileToolArgs<'p1_task'>, reason: string) =>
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
    async (args: MobileToolArgs<'p1_chat'>, reason: string) =>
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
    async (args: MobileToolArgs<'p1_agent'>, reason: string) =>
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
    async (args: MobileToolArgs<'p1_system'>, reason: string) =>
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
    async (args: MobileToolArgs<'p1_file'>, reason: string) =>
      executeStructuredTool(
        'p1_file',
        args,
        reason,
        'Sign in to load personalization.',
        'File action failed',
        true
      ),
    [executeStructuredTool]
  );

  const executeTerminalTool = useCallback(
    async (args: MobileToolArgs<'p1_terminal'>, reason: string) =>
      executeStructuredTool(
        'p1_terminal',
        args,
        reason,
        'Sign in to use the terminal.',
        'Terminal action failed',
        true
      ),
    [executeStructuredTool]
  );

  const initializeChatSession = useCallback(
    async (args: {
      agentId: string;
      deviceId?: string | null;
      workspaceId?: string | null;
      context?: string | null;
      userInitiated?: boolean;
    }): Promise<InitSessionResponse & { deviceId: string | null; workspaceId: string | null }> => {
      if (!hasSession) {
        throw new Error('Sign in to start a chat.');
      }

      const resolvedAgent = resolveAgentTarget(
        args.agentId,
        args.deviceId ?? activeRemoteDeviceIdRef.current
      );
      const workspaceId = toTrimmedString(args.workspaceId);
      const query: Record<string, string> = {
        agentId: resolvedAgent.baseAgentId,
      };
      if (resolvedAgent.deviceId) {
        query.deviceId = resolvedAgent.deviceId;
      }
      if (workspaceId) {
        query.workspaceId = workspaceId;
      }

      const url = remoteRuntimeClient.url(
        RuntimeApiEndpoint.INIT_SESSION,
        {},
        {
          query,
        }
      );
      const response = await remoteRequester.request(url, {
        method: 'POST',
        body: {
          userInitiated: args.userInitiated ?? true,
          ...(toTrimmedString(args.context) ? { context: toTrimmedString(args.context) } : {}),
        },
        encrypt: true,
        extraHeaders: workspaceId ? { 'x-aglit-workspace-id': workspaceId } : undefined,
      });

      const payload = await parseRemoteJsonResponse<InitSessionResponse>(response.clone()).catch(
        () => null
      );
      if (!response.ok || payload?.success !== true || !toTrimmedString(payload.sessionId)) {
        const errorMessage =
          payload?.error ||
          (response.ok
            ? 'Chat session did not return a session ID.'
            : `Start chat failed (${response.status})`);
        throw new Error(errorMessage);
      }

      return {
        ...payload,
        deviceId: resolvedAgent.deviceId,
        workspaceId,
      };
    },
    [
      activeRemoteDeviceIdRef,
      hasSession,
      parseRemoteJsonResponse,
      remoteRequester,
      remoteRuntimeClient,
      resolveAgentTarget,
    ]
  );

  return {
    normalizeStructuredToolResult,
    parseToolExecutionResult,
    initializeChatSession,
    executeTaskTool,
    executeChatTool,
    executeAgentTool,
    executeSystemTool,
    executeFileTool,
    executeTerminalTool,
  };
}
