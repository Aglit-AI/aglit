import { randomUUID, createHash } from 'node:crypto';

type Item = Record<string, any>;
export type GeminiBinding = { name: string; namespace?: string; custom?: boolean; wireName: string };
export type GeminiCall = GeminiBinding & { vendorId?: string; signature?: string };
const toolKey = (name: string, namespace?: string) => JSON.stringify([namespace ?? null, name]);
const object = (value: unknown): value is Item => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const validName = (name: unknown): name is string => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_.:-]{0,127}$/.test(name);

function compileGeminiTools(body: Item, input: Item[]) {
  const extraTools: Item[] = [];
  for (const item of input) if (object(item) && item.type === 'additional_tools') {
    if (!Array.isArray(item.tools) || Object.keys(item).some(key => !['type', 'tools'].includes(key)))
      throw new Error('Unsupported Gemini tool declarations');
    extraTools.push(...item.tools);
  }
  const declarations: Item[] = [];
  const bindings = new Map<string, GeminiBinding>();
  const declaredNames = new Map<string, GeminiBinding>();
  const declarationsByKey = new Map<string, string>();
  if (body.tools !== undefined && !Array.isArray(body.tools)) throw new Error('Unsupported Gemini tools');
  let visited = 0;
  const declare = (tool: Item, depth = 0, namespace?: string) => {
    if (!object(tool) || ++visited > 256 || depth > 4 || (namespace !== undefined && !validName(namespace)) ||
        (tool.description !== undefined && typeof tool.description !== 'string')) throw new Error('Unsupported Gemini tool');
    if (tool.type === 'namespace') {
      if (!validName(tool.name) || !Array.isArray(tool.tools) ||
          Object.keys(tool).some(key => !['type', 'name', 'description', 'tools'].includes(key)))
        throw new Error('Unsupported Gemini tool namespace');
      for (const nested of tool.tools) declare(nested, depth + 1, namespace ? namespace + '.' + tool.name : tool.name);
      return;
    }
    const custom = tool.type === 'custom';
    if ((!custom && tool.type !== 'function') || !validName(tool.name) ||
        (!custom && !object(tool.parameters)) ||
        Object.keys(tool).some(key => !(custom
          ? ['type', 'name', 'description', 'format', 'defer_loading']
          : ['type', 'name', 'description', 'parameters', 'strict', 'defer_loading']).includes(key)))
      throw new Error('Unsupported Gemini tool');
    if (custom && tool.format !== undefined && (!object(tool.format) ||
        !['text', 'grammar'].includes(tool.format.type) ||
        (tool.format.type === 'grammar' && (!['lark', 'regex'].includes(tool.format.syntax) || typeof tool.format.definition !== 'string')) ||
        Object.keys(tool.format).some(key => !(tool.format.type === 'text' ? ['type'] : ['type', 'syntax', 'definition']).includes(key))))
      throw new Error('Unsupported Gemini custom tool format');
    const key = toolKey(tool.name, namespace);
    const fingerprint = JSON.stringify(tool);
    const previous = declarationsByKey.get(key);
    if (previous !== undefined) {
      // A continuation may retain the original additional_tools declaration.
      // Identical repetition is harmless; changed or conflicting declarations fail.
      if (previous !== fingerprint) throw new Error('Ambiguous Gemini tool declaration');
      return;
    }
    declarationsByKey.set(key, fingerprint);
    const wireName = !namespace && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(tool.name) ? tool.name
      : 'aglit_' + createHash('sha256').update(toolKey(tool.name, namespace)).digest('hex').slice(0,24);
    if (bindings.has(wireName)) throw new Error('Ambiguous Gemini tool');
    const binding = { name: tool.name, wireName, ...(namespace ? { namespace } : {}), ...(custom ? { custom: true } : {}) };
    bindings.set(wireName, binding); declaredNames.set(toolKey(tool.name, namespace), binding);
    declarations.push({ name: wireName, description: [tool.description, 'Codex tool: ' + (namespace ? namespace + '.' : '') + tool.name].filter(value => typeof value === 'string').join('\n'),
      parametersJsonSchema: custom ? { type: 'object', properties: { input: { type: 'string',
        description: 'Raw tool input. ' + JSON.stringify(tool.format ?? { type: 'text' }) } }, required: ['input'], additionalProperties: false } : tool.parameters });
  };
  for (const tool of [...(body.tools ?? []), ...extraTools]) declare(tool);
  return { declarations, bindings, declaredNames };
}

const inlineImage = (url: unknown): Item => {
  if (typeof url !== 'string') throw new Error('Gemini requires an embedded image');
  const image = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(url);
  if (!image) throw new Error('Gemini requires an embedded image');
  return { inlineData: { mimeType: image[1], data: image[2] } };
};

/** Convert the admitted Responses wire contract, retaining tool names and instructions.
 * No provider tool or agent runs here: Codex executes returned calls in the VM. */
export function toCustomerGeminiRequest(body: Item, input: Item[], savedCalls: ReadonlyMap<string, GeminiCall>) {
  const calls = new Map(savedCalls);
  const contents: Item[] = [];
  const system: string[] = [];
  const { declarations, bindings, declaredNames } = compileGeminiTools(body, input);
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
    if (item.type === 'additional_tools') continue;
    if (item.type === 'reasoning') continue; // No opaque Codex reasoning is sent to another provider.
    if (item.type === 'function_call' || item.type === 'custom_tool_call') {
      const custom = item.type === 'custom_tool_call';
      if (!validName(item.name) || typeof item.call_id !== 'string' ||
          typeof (custom ? item.input : item.arguments) !== 'string')
        throw new Error('Unsupported Gemini tool call');
      const args = custom ? { input: item.input } : JSON.parse(item.arguments);
      if (!object(args)) throw new Error('Unsupported Gemini tool arguments');
      const saved = calls.get(item.call_id);
      if (item.namespace !== undefined && !validName(item.namespace)) throw new Error('Unsupported Gemini namespace');
      if (saved && (saved.name !== item.name || saved.namespace !== item.namespace || Boolean(saved.custom) !== custom))
        throw new Error('Gemini tool association changed');
      const binding = saved ?? declaredNames.get(toolKey(item.name, item.namespace));
      if (!binding || Boolean(binding.custom) !== custom) throw new Error('Gemini tool declaration unavailable');
      calls.set(item.call_id, binding);
      append('model', [{ functionCall: { name: binding.wireName, args,
        ...(saved?.vendorId ? { id: saved.vendorId } : {}) },
        ...(saved?.signature ? { thoughtSignature: saved.signature } : {}) }]);
      continue;
    }
    if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output') {
      const call = typeof item.call_id === 'string' ? calls.get(item.call_id) : undefined;
      if (!call || (!Array.isArray(item.output) && typeof item.output !== 'string') || Boolean(call.custom) !== (item.type === 'custom_tool_call_output'))
        throw new Error('Gemini tool result has no matching call');
      let output: unknown = item.output;
      const images: Item[] = [];
      if (Array.isArray(item.output)) {
        const texts: string[] = [];
        for (const part of item.output) {
          if (!object(part)) throw new Error('Unsupported Gemini tool result');
          if (part.type === 'input_text' && typeof part.text === 'string') texts.push(part.text);
          else if (part.type === 'input_image') images.push(inlineImage(part.image_url));
          else throw new Error('Unsupported Gemini tool result');
        }
        output = texts;
      } else {
        try { output = JSON.parse(item.output); } catch { /* Plain tool text remains unchanged. */ }
      }
      append('user', [{ functionResponse: { name: call.wireName, response: { output },
        ...(call.vendorId ? { id: call.vendorId } : {}) } }, ...images]);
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
        parts.push(inlineImage(piece.image_url));
      } else throw new Error('Unsupported Gemini content');
    }
    append(item.role === 'assistant' ? 'model' : 'user', parts);
  }
  if (declarations.length > 256 || !contents.length) throw new Error('Unsupported Gemini request');
  const choice = body.tool_choice;
  let functionCallingConfig: Item = { mode: 'AUTO' };
  if (choice === 'none') functionCallingConfig = { mode: 'NONE' };
  else if (choice === 'required') functionCallingConfig = { mode: 'ANY' };
  else if (object(choice) && ['function', 'custom'].includes(choice.type) && validName(choice.name) &&
      Object.keys(choice).every(key => ['type', 'name', 'namespace'].includes(key)) &&
      (choice.namespace === undefined || validName(choice.namespace)) &&
      declaredNames.has(toolKey(choice.name, choice.namespace)) &&
      Boolean(declaredNames.get(toolKey(choice.name, choice.namespace))!.custom) === (choice.type === 'custom'))
    functionCallingConfig = { mode: 'ANY', allowedFunctionNames: [declaredNames.get(toolKey(choice.name, choice.namespace))!.wireName] };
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
  return { request: { model: body.model, contents, config }, bindings };
}

export function fromCustomerGeminiResponse(result: Item, model: string, bindings: ReadonlyMap<string, GeminiBinding>) {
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
    else if (object(part.functionCall) && validName(part.functionCall.name) &&
        (part.functionCall.args === undefined || object(part.functionCall.args))) {
      flush();
      const args = part.functionCall.args ?? {};
      const callId = 'call_' + randomUUID();
      const binding = bindings.get(part.functionCall.name);
      if (!binding) throw new Error('Undeclared Gemini tool response');
      const custom = Boolean(binding.custom);
      if (custom && (typeof args.input !== 'string' || Object.keys(args).some(key => key !== 'input')))
        throw new Error('Gemini custom tool input unavailable');
      calls.set(callId, { ...binding,
        ...(custom ? { custom: true } : {}),
        ...(typeof part.functionCall.id === 'string' ? { vendorId: part.functionCall.id } : {}),
        ...(typeof part.thoughtSignature === 'string' ? { signature: part.thoughtSignature } : {}) });
      output.push({ id: (custom ? 'ctc_' : 'fc_') + randomUUID(), type: custom ? 'custom_tool_call' : 'function_call', call_id: callId,
        name: binding.name, ...(binding.namespace ? { namespace: binding.namespace } : {}), ...(custom ? { input: args.input } : { arguments: JSON.stringify(args) }), status: 'completed' });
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
      ...(item.type === 'message' ? { content: [] } : item.type === 'custom_tool_call' ? { input: '' } : { arguments: '' }) } });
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
      const custom = item.type === 'custom_tool_call';
      const value = custom ? item.input : item.arguments;
      const event = custom ? 'response.custom_tool_call_input' : 'response.function_call_arguments';
      for (let offset = 0; offset < value.length; offset += 4096)
        emit(event + '.delta', { ...common, delta: value.slice(offset, offset + 4096) });
      emit(event + '.done', { ...common, ...(custom ? { input: value } : { arguments: value }) });
    }
    emit('response.output_item.done', { output_index, item });
  });
  emit(response.status === 'incomplete' ? 'response.incomplete' : 'response.completed', { response });
  return events.join('');
}
