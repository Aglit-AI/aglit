import { useCallback } from 'react';

export function useMobileToolExecutors(props: any) {
  const {
    hasSession,
    accessTokenRef,
    refreshAccessTokenSafely,
    resolveAgentTarget,
    rootAgentId,
    activeRemoteDeviceIdRef,
    appendRemoteAccessDeviceId,
    remoteAccessApiUrl,
    buildSignedRequest,
    decryptResponseData,
    handleAccountDeleted,
  } = props;

  const parseToolExecutionResult = useCallback(
    (payload: unknown): Record<string, unknown> | null => {
      const toRecord = (value: unknown): Record<string, unknown> | null =>
        value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
      const hasMeaningfulKeys = (
        value: Record<string, unknown> | null
      ): value is Record<string, unknown> => Boolean(value && Object.keys(value).length > 0);
      const isToolResultRecord = (
        value: Record<string, unknown> | null
      ): value is Record<string, unknown> =>
        Boolean(
          value &&
          (typeof value.success === 'boolean' ||
            typeof value.isError === 'boolean' ||
            Array.isArray(value.content) ||
            hasMeaningfulKeys(toRecord(value._meta)))
        );
      const parseTextContent = (value: unknown): Record<string, unknown> | null => {
        if (!Array.isArray(value)) {
          return null;
        }
        for (const item of value) {
          const record = toRecord(item);
          const text = typeof record?.text === 'string' ? record.text : null;
          if (!text || record?.type !== 'text') {
            continue;
          }
          try {
            const parsed = JSON.parse(text);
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

      const topLevel = toRecord(payload);
      if (!topLevel) {
        return null;
      }

      const resultRecord = toRecord(topLevel.result);
      const metaRecord = toRecord(resultRecord?._meta);
      const metaResultRecord = toRecord(metaRecord?.result);
      const resultContent = resultRecord ? resultRecord.content : undefined;
      if (hasMeaningfulKeys(metaResultRecord)) {
        return metaResultRecord;
      }

      if (isToolResultRecord(resultRecord)) {
        return resultRecord;
      }

      if (metaRecord && typeof metaRecord.success === 'boolean') {
        return metaRecord;
      }

      const contentRecord = parseTextContent(resultContent);
      if (contentRecord) {
        return contentRecord;
      }

      const topMetaRecord = toRecord(topLevel._meta);
      const topMetaResultRecord = toRecord(topMetaRecord?.result);
      const topLevelContent = topLevel.content;
      if (hasMeaningfulKeys(topMetaResultRecord)) {
        return topMetaResultRecord;
      }

      if (isToolResultRecord(topLevel)) {
        return topLevel;
      }

      if (topMetaRecord && typeof topMetaRecord.success === 'boolean') {
        return topMetaRecord;
      }

      const topContentRecord = parseTextContent(topLevelContent);
      if (topContentRecord) {
        return topContentRecord;
      }

      return topLevel;
    },
    []
  );

  const executeTool = useCallback(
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

      const getBearerToken = async (): Promise<string> => {
        let token = accessTokenRef.current;
        if (!token) {
          await refreshAccessTokenSafely();
          token = accessTokenRef.current;
        }
        if (!token) {
          throw new Error('Missing access token');
        }
        return token.startsWith('Bearer ') ? token : `Bearer ${token}`;
      };

      const executeOnce = async (): Promise<Response> => {
        const resolvedAgent = resolveAgentTarget(rootAgentId, activeRemoteDeviceIdRef.current);
        const toolUrl = appendRemoteAccessDeviceId(
          `${remoteAccessApiUrl}/agents/${encodeURIComponent(
            resolvedAgent.baseAgentId
          )}/tools/execute`,
          resolvedAgent.deviceId
        );
        const requestPayload = {
          params: {
            name: toolName,
            arguments: {
              ...args,
              x_aglit_ai_tool_reason: reason,
            },
          },
        };
        const signedRequest = buildSignedRequest('POST', requestPayload, {
          encrypt: true,
        });
        const bearerToken = await getBearerToken();
        const headers = {
          ...signedRequest.headers,
          Authorization: signedRequest.headers.Authorization || bearerToken,
          'X-Aglit-Authorization': signedRequest.headers['X-Aglit-Authorization'] || bearerToken,
        };
        return fetch(toolUrl, {
          method: 'POST',
          headers,
          body: signedRequest.body,
        });
      };

      let response = await executeOnce();
      if (response.status === 401) {
        await refreshAccessTokenSafely();
        response = await executeOnce();
      }

      if (!response.ok) {
        const errorPayload = await response.json().catch(() => null);
        if (response.status === 403) {
          await handleAccountDeleted();
        }
        const error = new Error(
          errorPayload?.message || errorPayload?.error || `${requestLabel} (${response.status})`
        ) as Error & { status?: number; body?: unknown };
        error.status = response.status;
        error.body = errorPayload;
        throw error;
      }

      const rawData = await response.json();
      const decryptedData = decryptResponseData(rawData);
      const parsedResult = parseToolExecutionResult(decryptedData);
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
      accessTokenRef,
      activeRemoteDeviceIdRef,
      appendRemoteAccessDeviceId,
      buildSignedRequest,
      decryptResponseData,
      handleAccountDeleted,
      hasSession,
      parseToolExecutionResult,
      refreshAccessTokenSafely,
      remoteAccessApiUrl,
      resolveAgentTarget,
      rootAgentId,
    ]
  );

  const executeTaskTool = useCallback(
    async (args: Record<string, unknown>, reason: string) =>
      executeTool('p1_task', args, reason, 'Sign in to run tasks.', 'Task action failed', true),
    [executeTool]
  );

  const executeChatTool = useCallback(
    async (args: Record<string, unknown>, reason: string) =>
      executeTool(
        'p1_chat',
        args,
        reason,
        'Sign in to manage sessions.',
        'Chat action failed',
        true
      ),
    [executeTool]
  );

  const executeAgentTool = useCallback(
    async (args: Record<string, unknown>, reason: string) =>
      executeTool(
        'p1_agent',
        args,
        reason,
        'Sign in to load agent details.',
        'Agent action failed',
        true
      ),
    [executeTool]
  );

  const executeSystemTool = useCallback(
    async (args: Record<string, unknown>, reason: string) =>
      executeTool(
        'p1_system',
        args,
        reason,
        'Sign in to load personalization.',
        'System action failed',
        false
      ),
    [executeTool]
  );

  const executeFileTool = useCallback(
    async (args: Record<string, unknown>, reason: string) =>
      executeTool(
        'p1_file',
        args,
        reason,
        'Sign in to load personalization.',
        'File action failed',
        true
      ),
    [executeTool]
  );

  return {
    parseToolExecutionResult,
    executeTaskTool,
    executeChatTool,
    executeAgentTool,
    executeSystemTool,
    executeFileTool,
  };
}
