import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { RUNTIME_API_ROUTE_DEFS, type ExecuteOnDeviceComputerToolInput, type OnDeviceComputerToolResult } from '@aglit-ai/types/generated/runtime-api-types';
import { validateNativeInput } from './schemaValidation';
import { executeApprovedMobileTool } from './toolTrust';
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

  constructor(execute: (input: ExecuteOnDeviceComputerToolInput, signal: AbortSignal) => Promise<OnDeviceComputerToolResult>, computerLabel = 'This mobile computer') {
    const body = RUNTIME_API_ROUTE_DEFS.executeOnDeviceComputerTool.requestBodySchema!;
    const inputSchema = { type: 'object' as const, properties: { request: body }, required: ['request'], additionalProperties: false };
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{
      name: 'local_tool', description: 'Read, write and edit local files, run the virtual Bash terminal, or control the browser through Vitre.', inputSchema,
    }] }));
    this.server.setRequestHandler(CallToolRequestSchema, async (request, context) => {
      if (request.params.name !== 'local_tool') throw new Error('Unknown local tool');
      validateNativeInput(inputSchema, request.params.arguments);
      const input = request.params.arguments!.request as ExecuteOnDeviceComputerToolInput;
      try {
        const result = await executeApprovedMobileTool(input, compatibleSignal(context.signal), (approved, signal) => requestMobileToolApproval(approved, signal, computerLabel), execute);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
      } catch (error) {
        return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Local tool failed' }] };
      }
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    this.ready = (async () => { await this.server.connect(serverTransport); await this.client.connect(clientTransport); })();
    void this.ready.catch(() => {});
  }

  async call(input: ExecuteOnDeviceComputerToolInput, signal?: AbortSignal): Promise<OnDeviceComputerToolResult> {
    validateNativeInput(RUNTIME_API_ROUTE_DEFS.executeOnDeviceComputerTool.requestBodySchema!, input);
    if (signal?.aborted) throw new Error('Stopped');
    await this.ready;
    const result = await this.client.callTool({ name: 'local_tool', arguments: { request: input } }, undefined, { signal: signal ? compatibleSignal(signal) : undefined, timeout: 120000 });
    const content = result.content as Array<{ type: string; text?: string }>;
    const text = content.filter(item => item.type === 'text').map(item => item.text ?? '').join('\n');
    if (result.isError) throw new Error(text);
    return JSON.parse(text) as OnDeviceComputerToolResult;
  }
}
