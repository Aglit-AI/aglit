import { dispatchClaudePool } from '@aglit-ai/runtime-api/node/providers/claude-pool';
import type { ModelDispatch } from '@aglit-ai/runtime-api/node/providers/model-connection-service';
import type { RuntimeApi } from '@aglit-ai/types';
import { PathManager } from '../../utils/path-manager';
import { resolveClaudeCodeCli } from './claude-code-invocation';

type Request = RuntimeApi.ModelResponseRequest;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// Signed phone builds send just these three fields. The desktop broker also sends
// beta_query, even when false. This identifies the format only, never authority.
export function phoneMessages(body: Request): boolean {
  const meta = body.metadata;
  return record(meta) && Object.keys(meta).length === 3 && meta.aglit_protocol === 'anthropic-messages' &&
    meta.path === 'messages' && meta.anthropic_version === '2023-06-01' && body.stream === true &&
    PathManager.getProviderHomes().claude.source === 'user';
}

function dispatch(response: Response): ModelDispatch {
  return { response, release: async () => { await response.body?.cancel().catch(() => undefined); } };
}

// The existing phone translates Messages events back into Responses events and
// owns all tool execution. Never execute a supplied function on the computer.
type NativeReply = {
  id: string;
  usage: { input_tokens: number; output_tokens: number };
  output: Array<{ type: 'function_call'; name: string; call_id: string; arguments: string }
    | { type: 'message'; content: Array<{ text: string }> }>;
};
function messagesReply(model: string, result: NativeReply): Response {
  const item = result.output?.[0];
  const tool = item?.type === 'function_call';
  if (!tool && typeof item?.content?.[0]?.text !== 'string') throw Error('Missing Claude reply');
  const block = tool ? { type: 'tool_use', id: item.call_id, name: item.name, input: {} }
    : { type: 'text', text: '' };
  const delta = tool ? { type: 'input_json_delta', partial_json: item.arguments }
    : { type: 'text_delta', text: item.content[0].text };
  const events = [
    { type: 'message_start', message: { id: result.id, type: 'message', role: 'assistant', model,
      content: [], stop_reason: null, stop_sequence: null,
      usage: { input_tokens: result.usage.input_tokens, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: result.usage.output_tokens } },
    { type: 'message_stop' },
  ];
  return new Response(events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''),
    { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

/** The authenticated owner can use their own computer's restricted Claude Code
 * for a stateless phone turn. No account export, session creation or HTTP retry. */
export async function relayPersonalClaude(body: Request, signal: AbortSignal, assertCurrent: () => Promise<void>): Promise<ModelDispatch> {
  const input: unknown = body.input;
  if (!record(input) || input.model !== body.model || input.stream !== true || !Array.isArray(input.messages) ||
      !input.messages.length || body.previous_response_id || (input.tools != null && !Array.isArray(input.tools)))
    return dispatch(Response.json({error: 'invalid_phone_messages'}, {status: 400}));
  const tools = (Array.isArray(input.tools) ? input.tools : []).map(tool => {
    if (!record(tool) || typeof tool.name !== 'string' || !record(tool.input_schema))
      throw Error('Invalid phone tool');
    return { type: 'function', name: tool.name, description: tool.description, parameters: tool.input_schema };
  });
  const choice = record(input.tool_choice) ? input.tool_choice : {};
  const selectedTools = choice.type === 'tool' ? tools.filter(tool => tool.name === choice.name) : tools;
  const toolChoice = choice.type === 'any' || choice.type === 'tool' ? 'required' :
    choice.type === 'none' ? 'none' : 'auto';
  if (toolChoice === 'required' && !selectedTools.length)
    return dispatch(Response.json({error: 'invalid_phone_tool_choice'}, {status: 400}));
  // The restricted adapter invokes a native executable in an empty directory
  // with only HOME and PATH. Never substitute the physical user's login for an
  // isolated runtime, managed guest or explicit Claude configuration directory.
  const { cli } = await resolveClaudeCodeCli();
  if (!cli || cli.prefixArgs.length || PathManager.getProviderHomes().claude.source !== 'user')
    return dispatch(Response.json({error: 'personal_claude_unavailable'}, {status: 503}));
  await assertCurrent();
  signal.throwIfAborted();
  try {
    const response = await dispatchClaudePool(cli.command, {
      model: body.model, input: input.messages, stream: false, tools: selectedTools, tool_choice: toolChoice,
      instructions: typeof input.system === 'string' ? input.system : JSON.stringify(input.system ?? []),
    } as unknown as Request, signal);
    if (!response.ok) {
      console.warn('[ClaudePhoneRelay] Personal Claude Code refused a turn', { status: response.status });
      return dispatch(response);
    }
    const reply = messagesReply(body.model, await response.json() as NativeReply);
    console.info('[ClaudePhoneRelay] Personal Claude Code completed a phone turn');
    return dispatch(reply);
  } catch {
    signal.throwIfAborted();
    return dispatch(Response.json({error: 'personal_claude_failed'}, {status: 502}));
  }
}
