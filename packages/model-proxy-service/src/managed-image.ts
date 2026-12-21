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
    tools: [{ type: 'image_generation' }], tool_choice: 'auto',
  }));
}

type Item = { type?: string; status?: string; result?: string };
const completed = (item?: Item) => item?.type === 'image_generation_call' &&
  item.status === 'completed' && typeof item.result === 'string' && item.result.length > 0;

// Some streams put the PNG only on output_item.done. Never release a partial
// image or repeat a completed generation when a terminal event lacks the PNG.
export async function collectManagedImage(upstream: Response, signal: AbortSignal) {
  if (!upstream.body || !upstream.headers.get('content-type')?.includes('text/event-stream'))
    throw Error('Expected a Codex event stream');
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
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 64 * 1024 * 1024) throw Error('Image stream exceeded limit');
      pending += decoder.decode(chunk.value, { stream: true });
      const frames = pending.split(/\r?\n\r?\n/);
      pending = frames.pop()!;
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trimStart()).join('\n');
        if (!data || data === '[DONE]') continue;
        const event = JSON.parse(data);
        if (event.type === 'response.output_item.done' && completed(event.item)) image = event.item;
        if (event.type !== 'response.completed' || event.response?.status !== 'completed') continue;
        const response = event.response;
        if (Array.isArray(response.output)) image = response.output.find(completed) ?? image;
        return { status: 'completed', usage: response.usage,
          output: image ? [{ type: 'image_generation_call', status: 'completed', result: image.result }] : [] };
      }
    }
    throw Error('Incomplete image stream');
  } finally {
    signal.removeEventListener('abort', cancel);
    await reader.cancel().catch(() => {});
  }
}
