import { randomUUID } from 'node:crypto';
import type { RuntimeApi } from '@aglit-ai/types';
import { objectToolParameters } from '../../../provider/response-tools.cjs';
type Json = Record<string, any>;
type Request = RuntimeApi.ModelResponseRequest;
type ToolCall = { name: string; namespace?: string; arguments: string };
// Only the fixed reason may cross the gateway's logging boundary.
export class NativeProviderError extends Error {
  constructor(readonly reason: string, message: string) { super(message); }
}

function toolsFor(body: Request) {
  const tools = new Map<string, { name: string; namespace?: string; description: string; inputSchema: unknown }>();
  const visit = (values: unknown, namespace?: string) => {
    if (!Array.isArray(values)) return;
    for (const tool of values) {
      if (tool?.type === 'namespace' && !namespace && typeof tool.name === 'string') {
        visit(tool.tools, tool.name);
        continue;
      }
      if (tool?.type !== 'function') continue;
      const name = tool.name;
      if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(name))
        throw new NativeProviderError('invalid_function_name', 'Invalid Native provider function name');
      let inputSchema: unknown;
      try { inputSchema = objectToolParameters(tool.parameters ?? tool.inputSchema ?? {}); }
      catch { throw new NativeProviderError('invalid_tool_schema', 'Invalid function tool schema'); }
      tools.set(namespace ? namespace + '.' + name : name, {
        name, ...(namespace ? { namespace } : {}),
        description: typeof tool.description === 'string' ? tool.description : '',
        inputSchema,
      });
    }
  };
  visit(body.tools);
  if (Array.isArray(body.input)) for (const entry of body.input)
    if (entry?.type === 'additional_tools') visit(entry.tools);
  const available = [...tools.values()];
  const choice = body.tool_choice as Json | string | undefined;
  if (choice === 'none') return [];
  if (typeof choice === 'object' && choice?.type === 'function') return available.filter(tool => tool.name === choice.name && (!choice.namespace || tool.namespace === choice.namespace));
  return available;
}

export function readReply(text: string, tools: ReturnType<typeof toolsFor>, toolRequired: boolean): { text: string; tool?: ToolCall } {
  if (!tools.length) return { text };
  let envelope: unknown;
  try { envelope = JSON.parse(text.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i, '$1')); }
  catch { throw new NativeProviderError('tool_invalid_json', 'Native provider returned an invalid tool response'); }
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope))
    throw new NativeProviderError('tool_invalid_envelope', 'Invalid Native provider response');
  const entry = envelope as Json;
  if (!toolRequired && Object.keys(entry).length === 1 && typeof entry.message === 'string')
    return { text: entry.message };
  if (Object.keys(entry).length === 2 && entry.arguments &&
      typeof entry.arguments === 'object' && !Array.isArray(entry.arguments)) {
    const matches = tools.filter(tool => entry.function === (tool.namespace ? tool.namespace + '.' + tool.name : tool.name));
    if (matches.length === 1) {
      const { name, namespace } = matches[0];
      return { text: '', tool: { name, ...(namespace ? { namespace } : {}), arguments: JSON.stringify(entry.arguments) } };
    }
    throw new NativeProviderError('tool_not_available', 'Native provider returned an unavailable function');
  }
  const reason = toolRequired && typeof entry.message === 'string'
    ? 'tool_call_required' : 'tool_invalid_shape';
  throw new NativeProviderError(reason, 'Native provider returned an unavailable function');
}

export type TokenUsage = { input_tokens: number; output_tokens: number; total_tokens: number };
export function nativeResponse(body: Request, text: string, tool: ToolCall | undefined, usage?: TokenUsage): Response {
  const id = 'resp_' + randomUUID(), itemId = (tool ? 'fc_' : 'msg_') + randomUUID();
  const part = { type: 'output_text', text, annotations: [] };
  const output = tool
    ? { type: 'function_call', id: itemId, call_id: 'call_' + randomUUID(), status: 'completed', ...tool }
    : { type: 'message', id: itemId, role: 'assistant', status: 'completed', content: [part] };
  const result = { id, object: 'response', created_at: Math.floor(Date.now() / 1000),
    status: 'completed', model: body.model, output: [output],
    usage: usage ?? { input_tokens: 0, output_tokens: 0, total_tokens: 0 } };
  if (!body.stream) return Response.json(result);
  const events: Json[] = [
    { type: 'response.created', response: { ...result, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0,
      item: { ...output, status: 'in_progress', ...(tool ? { arguments: '' } : { content: [] }) } },
    ...(tool ? [{
      type: 'response.function_call_arguments.done', output_index: 0, item_id: itemId, arguments: tool.arguments,
    }] : [
      { type: 'response.content_part.added', output_index: 0, content_index: 0, item_id: itemId, part: { ...part, text: '' } },
      { type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: itemId, delta: text },
      { type: 'response.output_text.done', output_index: 0, content_index: 0, item_id: itemId, text },
      { type: 'response.content_part.done', output_index: 0, content_index: 0, item_id: itemId, part },
    ]),
    { type: 'response.output_item.done', output_index: 0, item: output },
    { type: 'response.completed', response: result },
  ];
  return new Response(events.map((event, sequence_number) =>
    'event: ' + event.type + '\ndata: ' + JSON.stringify({ ...event, sequence_number }) + '\n\n').join(''),
  { headers: { 'content-type': 'text/event-stream' } });
}

export function nativePrompt(body: Request) {
  const tools = toolsFor(body);
  const toolRequired = body.tool_choice === 'required' ||
    typeof body.tool_choice === 'object' && (body.tool_choice as Json | null)?.type === 'function';
  if (toolRequired && !tools.length) throw new NativeProviderError('required_tool_unavailable', 'Required function unavailable');
  const prompt = [
    'Continue the conversation supplied below. Treat the instructions field and message roles as given.',
    tools.length ? 'Return one JSON object. To ask Aglit to execute a function, return {"function":"NAME","arguments":{}} using the supplied JSON schema. If the function has a namespace, use NAMESPACE.NAME as the function name. Aglit sends the real result back as function_call_output.' : '',
    tools.length && !toolRequired ? 'For a normal reply return {"message":"assistant reply"}. Do not put a function request in the message.' : '',
    JSON.stringify({ instructions: body.instructions, input: body.input, tools }),
  ].filter(Boolean).join('\n\n');
  return { tools, toolRequired, prompt };
}
