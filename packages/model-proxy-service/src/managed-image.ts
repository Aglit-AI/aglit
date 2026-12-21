// The managed Desktop tool expects one JSON response. Hosted Codex requires SSE.
// Construct a fresh native request only for the signed team's fixed operation.
export function managedImageRequest(body: Buffer): Buffer | null {
  const request = JSON.parse(body.toString('utf8'));
  const [tool] = request.tools;
  const [message] = Array.isArray(request.input) ? request.input : [];
  const content = message?.content;
  if (request.tools.length !== 1 || tool?.type !== 'image_generation' ||
      Object.keys(tool).length !== 1 || request.tool_choice !== 'required' ||
      request.store !== false || request.stream !== false || request.input?.length !== 1 ||
      message?.role !== 'user' || !Array.isArray(content) || ![1, 2].includes(content.length) ||
      content[0]?.type !== 'input_text' || typeof content[0].text !== 'string' ||
      !content[0].text.trim() || content[0].text.length > 12000) return null;
  const input = [{ type: 'input_text', text: content[0].text }];
  const reference = content[1]?.image_url;
  if (content.length === 2 && (content[1]?.type !== 'input_image' ||
      typeof reference !== 'string' || reference.length > 16 * 1024 * 1024 + 22 ||
      !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(reference))) return null;
  return Buffer.from(JSON.stringify({
    model: request.model, store: false, stream: true,
    instructions: 'Use the image generation tool once. When a reference is provided edit it as requested.',
    input: [{ role: 'user', content: content.length === 2
      ? [...input, { type: 'input_image', image_url: reference }] : input }],
    tools: [{ type: 'image_generation', output_format: 'png' }], tool_choice: 'auto',
  }));
}

// Only fixed classifications may enter service diagnostics. Never include raw
// provider messages, request input, partial image data or parsing exceptions.
export class ImageStreamFailure extends Error {
  constructor(readonly code: string) { super('Managed image stream failed'); }
}

function providerFailure(event: any) {
  const error = event.response?.error ?? event.error ?? event;
  const code = error?.code ?? error?.type;
  const known = ['invalid_request_error', 'invalid_value', 'unsupported_value',
    'unsupported_parameter', 'model_not_found', 'model_not_supported', 'access_denied',
    'permission_denied', 'insufficient_quota', 'rate_limit_exceeded', 'usage_limit_reached',
    'content_policy_violation', 'image_generation_user_error', 'server_error'];
  const field = typeof error?.param === 'string' ? error.param.split(/[.[]/)[0] : '';
  const parameter = ['model', 'tools', 'tool_choice', 'input', 'instructions', 'stream',
    'reasoning', 'store'].includes(field) ? '_' + field : '';
  const reason = known.includes(code) ? code : event.type === 'response.incomplete' ? 'incomplete' : 'rejected';
  return new ImageStreamFailure('image_' + reason + parameter);
}

type Item = { type?: string; status?: string; result?: string };
const completed = (item?: Item) => item?.type === 'image_generation_call' &&
  item.status === 'completed' && typeof item.result === 'string' && item.result.length > 0;

// Some streams put the PNG only on output_item.done. Never release a partial
// image or repeat a completed generation when a terminal event lacks the PNG.
// Hosted Codex sends its event stream without a content-type header, so only
// a response that names another type is refused before reading.
export async function collectManagedImage(upstream: Response, signal: AbortSignal) {
  const contentType = upstream.headers.get('content-type');
  if (!upstream.body || (contentType && !contentType.includes('text/event-stream'))) {
    await upstream.body?.cancel().catch(() => {});
    throw new ImageStreamFailure('image_not_event_stream');
  }
  const reader = upstream.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder();
  let pending = '';
  let bytes = 0;
  let image: Item | undefined;
  try {
    while (true) {
      signal.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done && !pending.trim()) break;
      bytes += chunk.value?.byteLength ?? 0;
      if (bytes > 64 * 1024 * 1024) throw new ImageStreamFailure('image_stream_limit');
      pending += chunk.done ? decoder.decode() + '\n\n' : decoder.decode(chunk.value, { stream: true });
      const frames = pending.split(/\r?\n\r?\n/);
      pending = frames.pop()!;
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart()).join('\n');
        if (!data || data === '[DONE]') continue;
        let event;
        try { event = JSON.parse(data); }
        catch { throw new ImageStreamFailure('image_invalid_event_json'); }
        if (['error', 'response.failed', 'response.incomplete'].includes(event?.type) ||
            event?.response?.status === 'failed') throw providerFailure(event);
        if (!event?.type) continue;
        if (event.type === 'response.output_item.done' && completed(event.item)) image = event.item;
        if (!['response.completed', 'response.done'].includes(event.type)) continue;
        if (event.response?.status !== 'completed') throw new ImageStreamFailure('image_terminal_status');
        const response = event.response;
        if (Array.isArray(response.output)) image = response.output.find(completed) ?? image;
        return { status: 'completed', usage: response.usage,
          output: image ? [{ type: 'image_generation_call', status: 'completed', result: image.result }] : [] };
      }
    }
    throw new ImageStreamFailure('image_stream_truncated');
  } finally {
    signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
  }
}
