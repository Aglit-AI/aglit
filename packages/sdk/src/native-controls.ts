import { adaptNativeControl } from './native-control-adapter';
import { executeTool } from './tools-execute';

export type NativeControlRequest = {
  toolName: string;
  args: Record<string, unknown>;
  reason: string;
  employeeId: string;
  sessionId: string;
  internalCustomToolId?: string;
  timeoutMs?: number;
  skipDeferredPolling?: boolean;
};

export function unwrapNativeControlResult(response: unknown): Record<string, any> | null {
  const envelope = response as any;
  const result = envelope?.data?.result ?? envelope?.result ?? envelope?.data ?? envelope;
  if (!result || typeof result !== 'object') return null;
  return { ...result, ...result._meta, ...result.structuredContent,
    ...(result.isError === true ? { isError: true } : {}) };
}

/** Adapt structured custom-tool actions; ordinary tools and native execute/capture pass through.
 * The authenticated registry remains the execution and approval boundary. */
export async function executeNativeControl(request: NativeControlRequest): Promise<{ data: any }> {
  const invoke = async (native: NativeControlRequest) => {
    const deadline = Date.now() + (native.timeoutMs ?? 60_000);
    let response = await executeTool({ employeeId: native.employeeId, timeoutMs:native.timeoutMs, request: {
      method: 'tools/call',
      params: { name: native.toolName, arguments: { ...native.args, x_aglit_ai_tool_reason: native.reason } },
      _meta: { sessionId: native.sessionId, ...(native.internalCustomToolId ? {internalCustomToolId:native.internalCustomToolId} : {}) },
    } });
    const initial = unwrapNativeControlResult(response);
    if (initial?.deferred === true && native.skipDeferredPolling !== true) {
      const receipts = (initial.content ?? []).flatMap((item: any) => {
        if (item.type !== 'text' || typeof item.text !== 'string') return [];
        try { return [JSON.parse(item.text.split('\n')[0])]; } catch { return []; }
      }).filter((value: any) => value?.status === 'pending' && value.toolName === native.toolName);
      const executionId = receipts.length === 1 ? receipts[0].toolExecutionId : undefined;
      if (typeof executionId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(executionId) ||
          executionId !== initial.executionId) {
        throw new Error('Native pending execution has no matching receipt; do not replay the action.');
      }
      while (true) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new Error(`Native execution ${executionId} is still pending; inspect that execution before continuing or retrying.`);
        }
        const polled = await executeTool({ employeeId: native.employeeId,
          timeoutMs: Math.min(remaining, 10_000), request: {
            method: 'tools/call',
            params: { name: 'p1_system', arguments: { action: 'view_tool_result',
              toolExecutionId: executionId, x_aglit_ai_tool_reason: 'Read the existing native execution result' } },
            _meta: { sessionId: native.sessionId },
          } });
        const pollResult = unwrapNativeControlResult(polled);
        if (polled.data?.error || pollResult?.isError) {
          throw new Error('Native execution result could not be read; preserve the existing execution.');
        }
        const payloads = (pollResult?.content ?? []).flatMap((item: any) => {
          if (item.type !== 'text' || typeof item.text !== 'string') return [];
          try { return [JSON.parse(item.text.split('\n')[0])]; } catch { return []; }
        }).filter((value: any) => value?.action === 'view_tool_result');
        const completed = payloads.length === 1 ? payloads[0] : null;
        if (!completed || completed.toolExecutionId !== executionId ||
            completed.toolName !== native.toolName ||
            !['pending', 'completed', 'failed'].includes(completed.status)) {
          throw new Error('Native execution result does not match the original action.');
        }
        if (completed.status !== 'pending') {
          if (!completed.response || typeof completed.response !== 'object' ||
              Array.isArray(completed.response)) {
            throw new Error('Native execution finished without a readable result.');
          }
          response = { ...response, data: { ...response.data,
            result: { ...completed.response,
              isError: completed.status === 'failed' || completed.isError === true ||
                completed.response.isError === true } } };
          break;
        }
        await new Promise(resolve => setTimeout(resolve, Math.min(500, Math.max(0, deadline - Date.now()))));
      }
    }
    const result = unwrapNativeControlResult(response);
    if (response.data?.error || result?.isError || result?.success === false) {
      throw new Error(response.data?.error?.message ?? result?.content?.filter((item: any) => item.type === 'text').map((item: any) => item.text).join('\n') ?? 'Native registry execution failed.');
    }
    return response;
  };
  return await adaptNativeControl(request, invoke, unwrapNativeControlResult) as { data: any };
}
