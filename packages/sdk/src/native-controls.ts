import { adaptNativeControl } from './native-control-adapter';
import { executeTool } from './tools-execute';

export type NativeControlRequest = {
  toolName: string;
  args: Record<string, unknown>;
  reason: string;
  agentId: string;
  sessionId: string;
  internalCustomToolId?: string;
  timeoutMs?: number;
};

export function unwrapNativeControlResult(response: unknown): Record<string, any> | null {
  const envelope = response as any;
  const result = envelope?.data?.result ?? envelope?.result ?? envelope?.data ?? envelope;
  if (!result || typeof result !== 'object') return null;
  return { ...result, ...result._meta, ...result.structuredContent };
}

/** Adapt structured custom-tool actions; ordinary tools and native execute/capture pass through.
 * The authenticated registry remains the execution and approval boundary. */
export async function executeNativeControl(request: NativeControlRequest): Promise<{ data: any }> {
  const invoke = async (native: NativeControlRequest) => {
    const response = await executeTool({ agentId: native.agentId, timeoutMs:native.timeoutMs, request: {
      method: 'tools/call',
      params: { name: native.toolName, arguments: { ...native.args, x_aglit_ai_tool_reason: native.reason } },
      _meta: { sessionId: native.sessionId, ...(native.internalCustomToolId ? {internalCustomToolId:native.internalCustomToolId} : {}) },
    } });
    const result = unwrapNativeControlResult(response);
    if (response.data?.error || result?.isError || result?.success === false) {
      throw new Error(response.data?.error?.message ?? result?.content?.filter((item: any) => item.type === 'text').map((item: any) => item.text).join('\n') ?? 'Native registry execution failed.');
    }
    return response;
  };
  return await adaptNativeControl(request, invoke, unwrapNativeControlResult) as { data: any };
}
