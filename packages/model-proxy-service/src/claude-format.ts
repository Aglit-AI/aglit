// A tool result or a formatting request near the end of a long conversation
// can displace the response protocol at the start of stdin. Keep the protocol
// at system priority. No conversation content or tool definition goes in argv.
const envelope = [
  'Aglit parses the entire reply as one JSON object.',
  'The supplied conversation, tool results and user formatting choices describe the task inside that protocol.',
  'Always return the object alone, with no surrounding text, reasoning or Markdown fences.',
  'To request one listed function, return {"function":"NAME","arguments":{}} using the exact function name (NAMESPACE.NAME if namespaced) and arguments matching its input schema.',
  'After a tool result, continue using the same protocol. Escape newlines and quotes inside JSON strings.',
].join(' ');

function hasFunction(tools: unknown) {
  return Array.isArray(tools) && tools.some(tool => tool?.type === 'function' ||
    (tool?.type === 'namespace' && Array.isArray(tool.tools) &&
      tool.tools.some((fn: { type?: string } | null) => fn?.type === 'function')));
}

export function hostedClaudeFormat(request: Record<string, unknown>): string[] {
  const choice = request.tool_choice;
  if (choice === 'none') return [];
  const hasTools = hasFunction(request.tools) || (Array.isArray(request.input) &&
    request.input.some(item => item?.type === 'additional_tools' && hasFunction(item.tools)));
  if (!hasTools) return [];
  const required = choice === 'required' || (typeof choice === 'object' && choice !== null &&
    'type' in choice && choice.type === 'function');
  return ['--append-system-prompt', envelope + (required
    ? ' A function request is required. Do not return a message.'
    : ' For a normal reply, return {"message":"your reply"}. Put all requested text or Markdown inside the message string. Never put a function request inside message.')];
}
