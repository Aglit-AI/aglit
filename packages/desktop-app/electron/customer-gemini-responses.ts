import { randomUUID } from 'node:crypto';

type Item = Record<string, any>;
export type GeminiCall = { name: string; vendorId?: string; signature?: string };
const object = (value: unknown): value is Item => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const validName = (name: unknown): name is string => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/.test(name);

/** Convert the admitted Responses wire contract, retaining tool names and instructions.
 * No provider tool or agent runs here: Codex executes returned calls in the VM. */
export function toCustomerGeminiRequest(body: Item, input: Item[], savedCalls: ReadonlyMap<string, GeminiCall>) {
  const calls = new Map(savedCalls);
  const contents: Item[] = [];
  const system: string[] = [];
  if (body.instructions !== undefined) {
    if (typeof body.instructions !== 'string') throw new Error('Unsupported Gemini request');
    system.push(body.instructions);
  }
  const append = (role: string, parts: Item[]) => {
    if (!parts.length) return;
    const last = contents.at(-1);
    if (last?.role === role) last.parts.push(...parts);
    else contents.push({ role, parts });
  };
  for (const item of input) {
    if (!object(item)) throw new Error('Unsupported Gemini input');
    if (item.type === 'reasoning') continue; // No opaque Codex reasoning is sent to another provider.
    if (item.type === 'function_call') {
      if (!validName(item.name) || typeof item.call_id !== 'string' || typeof item.arguments !== 'string')
        throw new Error('Unsupported Gemini tool call');
      const args = JSON.parse(item.arguments);
      if (!object(args)) throw new Error('Unsupported Gemini tool arguments');
      const saved = calls.get(item.call_id);
      if (saved && saved.name !== item.name) throw new Error('Gemini tool association changed');
      calls.set(item.call_id, saved ?? { name: item.name });
      append('model', [{ functionCall: { name: item.name, args,
        ...(saved?.vendorId ? { id: saved.vendorId } : {}) },
        ...(saved?.signature ? { thoughtSignature: saved.signature } : {}) }]);
      continue;
    }
    if (item.type === 'function_call_output') {
      const call = typeof item.call_id === 'string' ? calls.get(item.call_id) : undefined;
      if (!call || typeof item.output !== 'string') throw new Error('Gemini tool result has no matching call');
      let output: unknown = item.output;
      try { output = JSON.parse(item.output); } catch { /* Plain tool text remains unchanged. */ }
      append('user', [{ functionResponse: { name: call.name, response: { output },
        ...(call.vendorId ? { id: call.vendorId } : {}) } }]);
      continue;
    }
    if (item.type !== undefined && item.type !== 'message') throw new Error('Unsupported Gemini input');
    if (!['user', 'assistant', 'system', 'developer'].includes(item.role)) throw new Error('Unsupported Gemini role');
    const pieces = typeof item.content === 'string' ? [{ type: 'input_text', text: item.content }] : item.content;
    if (!Array.isArray(pieces)) throw new Error('Unsupported Gemini content');
    const parts: Item[] = [];
    for (const piece of pieces) {
      if (!object(piece)) throw new Error('Unsupported Gemini content');
      if (['input_text', 'output_text', 'text'].includes(piece.type) && typeof piece.text === 'string') {
        if (['system', 'developer'].includes(item.role)) system.push(piece.text);
        else parts.push({ text: piece.text });
      } else if (piece.type === 'input_image' && item.role === 'user' && typeof piece.image_url === 'string') {
        // Never fetch a renderer/model-provided URL from the physical host.
        const image = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(piece.image_url);
        if (!image) throw new Error('Gemini requires an embedded image');
        parts.push({ inlineData: { mimeType: image[1], data: image[2] } });
      } else throw new Error('Unsupported Gemini content');
    }
    append(item.role === 'assistant' ? 'model' : 'user', parts);
  }
  const declarations: Item[] = [];
  if (body.tools !== undefined && !Array.isArray(body.tools)) throw new Error('Unsupported Gemini tools');
  for (const tool of body.tools ?? []) {
    if (!object(tool) || tool.type !== 'function' || !validName(tool.name) || !object(tool.parameters) ||
        Object.keys(tool).some(key => !['type', 'name', 'description', 'parameters', 'strict', 'defer_loading'].includes(key)))
      throw new Error('Unsupported Gemini tool');
    declarations.push({ name: tool.name, ...(typeof tool.description === 'string' ? { description: tool.description } : {}),
      parametersJsonSchema: tool.parameters });
  }
  if (declarations.length > 256 || !contents.length) throw new Error('Unsupported Gemini request');
  const choice = body.tool_choice;
  let functionCallingConfig: Item = { mode: 'AUTO' };
  if (choice === 'none') functionCallingConfig = { mode: 'NONE' };
  else if (choice === 'required') functionCallingConfig = { mode: 'ANY' };
  else if (object(choice) && choice.type === 'function' && validName(choice.name) && declarations.some(tool => tool.name === choice.name))
    functionCallingConfig = { mode: 'ANY', allowedFunctionNames: [choice.name] };
  else if (choice !== undefined && choice !== 'auto') throw new Error('Unsupported Gemini tool choice');
  const config: Item = {
    ...(system.length ? { systemInstruction: { parts: system.map(text => ({ text })) } } : {}),
    ...(declarations.length ? { tools: [{ functionDeclarations: declarations }], toolConfig: { functionCallingConfig } } : {}),
  };
  if (body.max_output_tokens !== undefined) {
    if (!Number.isInteger(body.max_output_tokens) || body.max_output_tokens < 1 || body.max_output_tokens > 65536)
      throw new Error('Unsupported Gemini token limit');
    config.maxOutputTokens = body.max_output_tokens;
  }
  return { model: body.model, contents, config };
}

export function fromCustomerGeminiResponse(result: Item, model: string) {
  const candidate = result.candidates?.[0];
  if (!object(candidate) || !Array.isArray(candidate.content?.parts) ||
      !['STOP', 'MAX_TOKENS', undefined].includes(candidate.finishReason))
    throw new Error('Gemini response unavailable');
  const output: Item[] = [];
  const calls = new Map<string, GeminiCall>();
  let text = '';
  const flush = () => {
    if (!text) return;
    output.push({ id: 'msg_' + randomUUID(), type: 'message', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text, annotations: [] }] }); text = '';
  };
  for (const part of candidate.content.parts) {
    if (!object(part)) throw new Error('Gemini response unavailable');
    if (part.thought) continue;
    if (typeof part.text === 'string') text += part.text;
    else if (object(part.functionCall) && validName(part.functionCall.name) && object(part.functionCall.args)) {
      flush();
      const callId = 'call_' + randomUUID();
      calls.set(callId, { name: part.functionCall.name,
        ...(typeof part.functionCall.id === 'string' ? { vendorId: part.functionCall.id } : {}),
        ...(typeof part.thoughtSignature === 'string' ? { signature: part.thoughtSignature } : {}) });
      output.push({ id: 'fc_' + randomUUID(), type: 'function_call', call_id: callId,
        name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args), status: 'completed' });
    } else throw new Error('Unsupported Gemini response');
  }
  flush();
  if (!output.length) throw new Error('Gemini response unavailable');
  const tokens = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
  const inputTokens = tokens(result.usageMetadata?.promptTokenCount);
  const outputTokens = tokens(result.usageMetadata?.candidatesTokenCount) + tokens(result.usageMetadata?.thoughtsTokenCount);
  const response = { id: 'resp_' + randomUUID(), object: 'response', created_at: Math.floor(Date.now() / 1000), model,
    status: candidate.finishReason === 'MAX_TOKENS' ? 'incomplete' : 'completed',
    error: null, incomplete_details: candidate.finishReason === 'MAX_TOKENS' ? { reason: 'max_output_tokens' } : null,
    output, parallel_tool_calls: true, usage: { input_tokens: inputTokens, output_tokens: outputTokens,
      total_tokens: inputTokens + outputTokens, input_tokens_details: { cached_tokens: tokens(result.usageMetadata?.cachedContentTokenCount) },
      output_tokens_details: { reasoning_tokens: tokens(result.usageMetadata?.thoughtsTokenCount) } } };
  return { response, calls };
}

/** Emit the Responses event sequence after the SDK completes inference. */
export function customerGeminiSse(response: Item): string {
  const events: string[] = []; let sequence = 0;
  const emit = (type: string, data: Item) => events.push(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`);
  const pending = { ...response, status: 'in_progress', output: [], usage: null };
  emit('response.created', { response: pending }); emit('response.in_progress', { response: pending });
  response.output.forEach((item: Item, output_index: number) => {
    emit('response.output_item.added', { output_index, item: { ...item, status: 'in_progress',
      ...(item.type === 'message' ? { content: [] } : { arguments: '' }) } });
    if (item.type === 'message') {
      const part = item.content[0];
      const common = { item_id: item.id, output_index, content_index: 0 };
      emit('response.content_part.added', { ...common, part: { ...part, text: '' } });
      for (let offset = 0; offset < part.text.length; offset += 4096)
        emit('response.output_text.delta', { ...common, delta: part.text.slice(offset, offset + 4096) });
      emit('response.output_text.done', { ...common, text: part.text });
      emit('response.content_part.done', { ...common, part });
    } else {
      const common = { item_id: item.id, output_index };
      for (let offset = 0; offset < item.arguments.length; offset += 4096)
        emit('response.function_call_arguments.delta', { ...common, delta: item.arguments.slice(offset, offset + 4096) });
      emit('response.function_call_arguments.done', { ...common, arguments: item.arguments });
    }
    emit('response.output_item.done', { output_index, item });
  });
  emit(response.status === 'incomplete' ? 'response.incomplete' : 'response.completed', { response });
  return events.join('');
}
