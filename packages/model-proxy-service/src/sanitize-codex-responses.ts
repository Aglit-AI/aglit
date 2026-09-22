export type CodexResponsesSanitizeRewrite = {
  applied: boolean;
  hoistedToolCount: number;
  droppedAdditionalToolsItems: number;
  rewrittenItemTypes: string[];
  flattenedNamespaceCount: number;
  droppedUnsupportedToolCount: number;
  clearedToolChoice: boolean;
};

const emptyRewrite = (): CodexResponsesSanitizeRewrite => ({
  applied: false,
  hoistedToolCount: 0,
  droppedAdditionalToolsItems: 0,
  rewrittenItemTypes: [],
  flattenedNamespaceCount: 0,
  droppedUnsupportedToolCount: 0,
  clearedToolChoice: false,
});

const INPUT_TYPE_ALIASES: Record<string, string> = {
  context_compaction: 'compaction',
  local_shell_call: 'shell_call',
  local_shell_call_output: 'shell_call_output',
};

const normalizeCustomToolCallId = (value: unknown): unknown =>
  typeof value === 'string' && value.startsWith('fc_') ? `ctc_${value.slice(3)}` : value;

const CODEX_TOOL_TYPES = new Set(['function', 'web_search', 'x_search']);

const agentMessageText = (item: Record<string, unknown>): string => {
  if (!Array.isArray(item.content)) {
    return typeof item.text === 'string' ? item.text : '';
  }
  return item.content
    .map(block => {
      if (!block || typeof block !== 'object' || Array.isArray(block)) {
        return '';
      }
      const record = block as Record<string, unknown>;
      if (typeof record.text === 'string' && record.text) {
        return record.text;
      }
      if (typeof record.encrypted_content === 'string') {
        return record.encrypted_content;
      }
      return '';
    })
    .join('');
};

const normalizeFunctionTool = (tool: Record<string, unknown>): Record<string, unknown> => {
  if (tool.parameters && typeof tool.parameters === 'object' && !Array.isArray(tool.parameters)) {
    return tool;
  }
  const nested =
    tool.function && typeof tool.function === 'object' && !Array.isArray(tool.function)
      ? (tool.function as Record<string, unknown>)
      : null;
  const nestedParameters =
    nested &&
    nested.parameters &&
    typeof nested.parameters === 'object' &&
    !Array.isArray(nested.parameters)
      ? nested.parameters
      : { type: 'object', properties: {} };
  return {
    ...tool,
    name: tool.name || nested?.name,
    parameters: nestedParameters,
  };
};

const flattenCodexTools = (
  tools: unknown[],
  rewrite: CodexResponsesSanitizeRewrite,
  preserveNativeTools = false
): unknown[] => {
  const flattened: unknown[] = [];
  for (const tool of tools) {
    if (!tool || typeof tool !== 'object' || Array.isArray(tool)) {
      continue;
    }
    const record = tool as Record<string, unknown>;
    // Native Codex dispatches custom tools (including exec) with a different
    // payload from JSON functions. Preserve its schema and namespace verbatim.
    if (preserveNativeTools && (record.type === 'namespace' || record.type === 'custom')) {
      flattened.push(record);
      continue;
    }
    if (record.type === 'namespace') {
      rewrite.flattenedNamespaceCount += 1;
      const inner = Array.isArray(record.tools) ? record.tools : [];
      flattened.push(...flattenCodexTools(inner, rewrite));
      continue;
    }
    if (record.type === 'custom' || record.type === 'mcp') {
      const name = typeof record.name === 'string' ? record.name : '';
      if (!name) {
        rewrite.droppedUnsupportedToolCount += 1;
        continue;
      }
      flattened.push(
        normalizeFunctionTool({
          type: 'function',
          name,
          description: record.description,
          parameters:
            record.parameters &&
            typeof record.parameters === 'object' &&
            !Array.isArray(record.parameters)
              ? record.parameters
              : record.type === 'custom'
                ? {
                    type: 'object',
                    properties: {
                      input: {
                        type: 'string',
                        description: 'Raw tool input. ' + JSON.stringify(record.format ?? {}),
                      },
                    },
                    required: ['input'],
                  }
                : { type: 'object', properties: {} },
        })
      );
      continue;
    }
    if (typeof record.type !== 'string' || !CODEX_TOOL_TYPES.has(record.type)) {
      rewrite.droppedUnsupportedToolCount += 1;
      continue;
    }
    flattened.push(record.type === 'function' ? normalizeFunctionTool(record) : record);
  }
  return flattened;
};

const rewriteCodexInputItem = (item: unknown): { item: unknown; originalType: string | null } => {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    return { item, originalType: null };
  }
  const record = item as Record<string, unknown>;
  const originalType = typeof record.type === 'string' ? record.type : '';
  if (originalType === 'custom_tool_call') {
    const normalizedId = normalizeCustomToolCallId(record.id);
    return normalizedId === record.id
      ? { item: record, originalType: null }
      : { item: { ...record, id: normalizedId }, originalType };
  }
  if (originalType === 'agent_message') {
    const text = agentMessageText(record);
    if (!text) {
      return { item: null, originalType };
    }
    return {
      item: {
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text }],
      },
      originalType,
    };
  }
  const aliased = INPUT_TYPE_ALIASES[originalType];
  if (aliased) {
    return { item: { ...record, type: aliased }, originalType };
  }
  return { item: record, originalType: null };
};

export const sanitizeCodexResponsesRecord = (
  record: Record<string, unknown>,
  options: { preserveNativeTools?: boolean } = {}
): { record: Record<string, unknown>; rewrite: CodexResponsesSanitizeRewrite } => {
  const rewrite = emptyRewrite();
  const nextRecord: Record<string, unknown> = { ...record };
  const extraTools: unknown[] = [];

  if (Array.isArray(record.input)) {
    const input: unknown[] = [];
    for (const item of record.input) {
      if (
        item &&
        typeof item === 'object' &&
        !Array.isArray(item) &&
        (item as Record<string, unknown>).type === 'additional_tools'
      ) {
        rewrite.droppedAdditionalToolsItems += 1;
        const tools = (item as Record<string, unknown>).tools;
        if (Array.isArray(tools)) {
          extraTools.push(...tools);
        }
        continue;
      }
      const rewritten = rewriteCodexInputItem(item);
      if (rewritten.originalType) {
        rewrite.rewrittenItemTypes.push(rewritten.originalType);
      }
      if (rewritten.item != null) {
        input.push(rewritten.item);
      }
    }
    if (
      rewrite.droppedAdditionalToolsItems > 0 ||
      rewrite.rewrittenItemTypes.length > 0 ||
      extraTools.length > 0
    ) {
      nextRecord.input = input;
    }
  }

  const originalTools = Array.isArray(record.tools) ? record.tools : [];
  const combinedTools = [...originalTools, ...extraTools];
  const flattenedTools = flattenCodexTools(combinedTools, rewrite, options.preserveNativeTools);
  rewrite.hoistedToolCount = extraTools.length;
  const toolsChanged =
    extraTools.length > 0 ||
    rewrite.flattenedNamespaceCount > 0 ||
    rewrite.droppedUnsupportedToolCount > 0 ||
    JSON.stringify(originalTools) !== JSON.stringify(flattenedTools);
  if (toolsChanged) {
    nextRecord.tools = flattenedTools;
  }

  const hasTools = (Array.isArray(nextRecord.tools) ? nextRecord.tools : originalTools).length > 0;
  if (!hasTools && nextRecord.tool_choice != null) {
    delete nextRecord.tool_choice;
    rewrite.clearedToolChoice = true;
  }

  rewrite.applied =
    rewrite.droppedAdditionalToolsItems > 0 ||
    rewrite.hoistedToolCount > 0 ||
    rewrite.rewrittenItemTypes.length > 0 ||
    rewrite.flattenedNamespaceCount > 0 ||
    rewrite.droppedUnsupportedToolCount > 0 ||
    rewrite.clearedToolChoice ||
    toolsChanged;
  return { record: rewrite.applied ? nextRecord : record, rewrite };
};

const FUNCTION_CALL_EVENT_REWRITES: Record<string, string> = {
  'response.function_call_arguments.delta': 'response.custom_tool_call_input.delta',
  'response.function_call_arguments.done': 'response.custom_tool_call_input.done',
};

const CODEX_NATIVE_FUNCTION_NAMES = new Set([
  'apply_patch',
  'bash',
  'exec',
  'grep_files',
  'image_generation',
  'read_file',
  'request_user_input',
  'shell',
  'unified_exec',
  'view_image',
  'wait',
  'web_search',
  'x_search',
]);

export const isAglitMcpToolName = (name: unknown): boolean => {
  if (typeof name !== 'string') {
    return false;
  }
  const trimmed = name.trim();
  if (!trimmed) {
    return false;
  }
  if (CODEX_NATIVE_FUNCTION_NAMES.has(trimmed.toLowerCase())) {
    return false;
  }
  return /p1_[a-z0-9_]+/i.test(trimmed) || /^(custom_|mcp__)/i.test(trimmed);
};

export const shouldRewriteFunctionCallToCustomTool = (name: unknown): boolean => {
  if (typeof name !== 'string' || !name.trim()) {
    return false;
  }
  return !CODEX_NATIVE_FUNCTION_NAMES.has(name.trim().toLowerCase());
};

export const collectCodexCustomToolNames = (body: Buffer): Set<string> => {
  const names = new Set<string>();
  const visit = (tools: unknown): void => {
    if (!Array.isArray(tools)) return;
    for (const tool of tools) {
      if (!tool || typeof tool !== 'object') continue;
      if (tool.type === 'namespace') visit(tool.tools);
      if (tool.type === 'custom' && typeof tool.name === 'string') names.add(tool.name);
    }
  };
  try {
    const record = JSON.parse(body.toString());
    visit(record.tools);
    for (const item of Array.isArray(record.input) ? record.input : []) {
      if (item?.type === 'additional_tools') visit(item.tools);
    }
  } catch {
    /* Non-Responses requests have no custom tool declarations. */
  }
  return names;
};

const rawCustomInput = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  try {
    const parsed = JSON.parse(value);
    return typeof parsed?.input === 'string' ? parsed.input : value;
  } catch {
    return value;
  }
};

const rewriteFunctionCallNode = (value: unknown, customNames?: Set<string>): unknown => {
  if (Array.isArray(value)) {
    return value.map(item => rewriteFunctionCallNode(item, customNames));
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  const record = value as Record<string, unknown>;
  const next: Record<string, unknown> = {};
  for (const [key, nested] of Object.entries(record)) {
    next[key] = rewriteFunctionCallNode(nested, customNames);
  }
  if (!customNames && typeof next.type === 'string' && FUNCTION_CALL_EVENT_REWRITES[next.type]) {
    next.type = FUNCTION_CALL_EVENT_REWRITES[next.type];
    next.item_id = normalizeCustomToolCallId(next.item_id);
  }
  const nestedFunctionName =
    next.function && typeof next.function === 'object' && !Array.isArray(next.function)
      ? (next.function as Record<string, unknown>).name
      : undefined;
  const toolName = next.name ?? nestedFunctionName;
  if (
    (next.type === 'function_call' || next.type === 'function') &&
    (customNames
      ? customNames.has(String(toolName))
      : shouldRewriteFunctionCallToCustomTool(toolName))
  ) {
    next.type = 'custom_tool_call';
    next.id = normalizeCustomToolCallId(next.id);
    if (typeof toolName === 'string' && next.name == null) {
      next.name = toolName;
    }
    if (next.input == null && next.arguments != null) {
      next.input = customNames ? rawCustomInput(next.arguments) : next.arguments;
    }
  }
  return next;
};

export const rewriteResponsesPayloadForCodexMcp = (payload: unknown): unknown =>
  rewriteFunctionCallNode(payload);

const rewriteJsonText = (jsonPart: string): string => {
  const trimmed = jsonPart.trim();
  if (!trimmed || trimmed === '[DONE]') {
    return jsonPart;
  }
  try {
    return JSON.stringify(rewriteResponsesPayloadForCodexMcp(JSON.parse(trimmed)));
  } catch {
    return jsonPart;
  }
};

export const rewriteResponsesSseText = (text: string): string =>
  text
    .split('\n')
    .map(line => {
      if (line.startsWith('data:')) {
        const prefix = line.startsWith('data: ') ? 'data: ' : 'data:';
        return `${prefix}${rewriteJsonText(line.slice(prefix.length))}`;
      }
      const trimmed = line.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        return rewriteJsonText(line);
      }
      return line;
    })
    .join('\n');

export const createCodexMcpResponseTransform = (
  customNames?: Set<string>
): TransformStream<Uint8Array, Uint8Array> => {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let rest = '';
  const customItems = new Map<string, string>();
  const rewriteLine = (line: string): string => {
    if (!customNames) return rewriteResponsesSseText(line);
    const prefix = line.startsWith('data: ') ? 'data: ' : line.startsWith('data:') ? 'data:' : '';
    try {
      const event = JSON.parse(line.slice(prefix.length));
      if (event.item?.type === 'function_call' && customNames.has(event.item.name)) {
        const originalId = String(event.item.id ?? event.output_index);
        customItems.set(originalId, String(normalizeCustomToolCallId(originalId)));
      }
      const key = String(event.item_id ?? event.output_index);
      const normalizedItemId = customItems.get(key);
      if (normalizedItemId && typeof event.item_id === 'string') {
        event.item_id = normalizedItemId;
      }
      if (normalizedItemId && event.type === 'response.function_call_arguments.delta') {
        // The JSON input wrapper is incomplete until arguments.done. The done
        // item carries the complete raw input; never stream wrapper bytes as code.
        return '';
      }
      if (normalizedItemId && event.type === 'response.function_call_arguments.done') {
        event.type = 'response.custom_tool_call_input.done';
        event.input = rawCustomInput(event.arguments);
        delete event.arguments;
      }
      return prefix + JSON.stringify(rewriteFunctionCallNode(event, customNames));
    } catch {
      return line;
    }
  };
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      rest += decoder.decode(chunk, { stream: true });
      const lines = rest.split('\n');
      rest = lines.pop() ?? '';
      if (lines.length === 0) {
        return;
      }
      controller.enqueue(encoder.encode(`${lines.map(rewriteLine).join('\n')}\n`));
    },
    flush(controller) {
      rest += decoder.decode();
      if (rest) {
        controller.enqueue(encoder.encode(rewriteLine(rest)));
      }
    },
  });
};

export const wrapUpstreamResponseForCodexMcp = (
  upstream: Response,
  customNames?: Set<string>
): Response => {
  if (!upstream.body) {
    return upstream;
  }
  return new Response(upstream.body.pipeThrough(createCodexMcpResponseTransform(customNames)), {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: upstream.headers,
  });
};

export const sanitizeCodexResponsesBody = (
  body: Buffer,
  options: { preserveNativeTools?: boolean } = {}
): { body: Buffer; rewrite: CodexResponsesSanitizeRewrite } => {
  const rewrite = emptyRewrite();
  if (!body.length) {
    return { body, rewrite };
  }
  try {
    const parsed = JSON.parse(body.toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { body, rewrite };
    }
    const result = sanitizeCodexResponsesRecord(parsed as Record<string, unknown>, options);
    if (!result.rewrite.applied) {
      return { body, rewrite: result.rewrite };
    }
    return {
      body: Buffer.from(JSON.stringify(result.record)),
      rewrite: result.rewrite,
    };
  } catch {
    return { body, rewrite };
  }
};
