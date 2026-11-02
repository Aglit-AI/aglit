import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { RUNTIME_API_ROUTE_DEFS, type ExecuteOnDeviceComputerToolInput, type OnDeviceComputerToolResult } from '@aglit-ai/types/generated/runtime-api-types';
import { validateNativeInput } from './schemaValidation';
import { executeApprovedMobileTool, mobileToolRiskScore, MOBILE_TOOL_APPROVAL_TIMEOUT_MS } from './toolTrust';
import { requestMobileToolApproval } from './toolApproval';

/** Hermes/RN supplies AbortSignal but older native versions omit this standard
 * method required by MCP. Adapt only signals crossing this private tool bridge.
 */
function compatibleSignal(signal: AbortSignal) {
  if (typeof signal.throwIfAborted !== 'function') {
    Object.defineProperty(signal, 'throwIfAborted', { configurable: true, value: () => {
      if (signal.aborted) throw signal.reason ?? new Error('Stopped');
    } });
  }
  return signal;
}

/** Standard MCP, private linked transports: no network port or web-page capability. */
export class MiniComputerMcp {
  private readonly client = new Client({ name: 'aglit-mini-computer', version: '1.0.0' });
  private readonly server = new Server({ name: 'aglit-local-tools', version: '1.0.0' }, { capabilities: { tools: {} } });
  private readonly ready: Promise<void>;
  private nextRequestId = 0;
  private risks = new Map<string, number>();
  private approvals = new Map<string, (input: Readonly<{ action: string }>, signal: AbortSignal) => Promise<boolean>>();

  constructor(execute: (input: ExecuteOnDeviceComputerToolInput, signal: AbortSignal) => Promise<OnDeviceComputerToolResult>, computerLabel = 'This mobile computer') {
    const body = RUNTIME_API_ROUTE_DEFS.executeOnDeviceComputerTool.requestBodySchema!;
    const inputSchema = { type: 'object' as const, properties: { request: body }, required: ['request'], additionalProperties: false };
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{
      name: 'local_tool', description: 'Read, write and edit workspace files or user-selected iPhone documents, select and save Photos, open app links, run the virtual Bash terminal, or control the browser through Vitre.', inputSchema,
    }] }));
    this.server.setRequestHandler(CallToolRequestSchema, async (request, context) => {
      if (request.params.name !== 'local_tool') throw new Error('Unknown local tool');
      validateNativeInput(inputSchema, request.params.arguments);
      const input = request.params.arguments!.request as ExecuteOnDeviceComputerToolInput;
      const approvalId = request.params._meta?.aglitApprovalId;
      const present = typeof approvalId === 'string' ? this.approvals.get(approvalId) : undefined;
      try {
        const result = await executeApprovedMobileTool(input, compatibleSignal(context.signal), (approved, signal) => requestMobileToolApproval(approved, signal, computerLabel, present), execute, typeof approvalId === 'string' ? this.risks.get(approvalId) : undefined);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Local tool failed' }] };
      }
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    this.ready = (async () => { await this.server.connect(serverTransport); await this.client.connect(clientTransport); })();
    void this.ready.catch(() => {});
  }

  async call(input: ExecuteOnDeviceComputerToolInput, signal?: AbortSignal, present?: (input: Readonly<{ action: string }>, signal: AbortSignal) => Promise<boolean>, riskScore?: number): Promise<OnDeviceComputerToolResult> {
    validateNativeInput(RUNTIME_API_ROUTE_DEFS.executeOnDeviceComputerTool.requestBodySchema!, input);
    if (signal?.aborted) throw new Error('Stopped');
    mobileToolRiskScore(riskScore);
    await this.ready;
    const approvalId = String(++this.nextRequestId);
    if (present) this.approvals.set(approvalId, present);
    if (riskScore !== undefined) this.risks.set(approvalId, riskScore);
    let result;
    try {
      result = await this.client.callTool({ name: 'local_tool', arguments: { request: input }, _meta: { aglitApprovalId: approvalId } }, undefined, { signal: signal ? compatibleSignal(signal) : undefined, timeout: MOBILE_TOOL_APPROVAL_TIMEOUT_MS + 120000 });
    } finally { this.approvals.delete(approvalId); this.risks.delete(approvalId); }
    const content = result.content as Array<{ type: string; text?: string }>;
    const text = content.filter(item => item.type === 'text').map(item => item.text ?? '').join('\n');
    if (result.isError) throw new Error(text);
    return JSON.parse(text) as OnDeviceComputerToolResult;
  }
}
