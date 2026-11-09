import type { VoiceToolCall, VoiceUpstream } from './providers/types';

/** Shape the Aglit voice client already accepts on the Codex data channel. */
export function delegationEvent(call: VoiceToolCall): string {
  let request = call.arguments;
  if (call.name === 'delegate_to_employee') {
    try {
      const args = JSON.parse(call.arguments) as { request?: unknown };
      if (args && typeof args.request === 'string') request = args.request;
    } catch { /* The raw arguments are still the delegated text. */ }
  }
  return JSON.stringify({
    type: 'delegation.created',
    item: {
      type: 'delegation',
      target: 'client',
      id: call.callId,
      content: [{ type: 'input_text', text: request }],
    },
  });
}

export type HarnessCommand =
  | { type: 'speak'; text: string }
  | { type: 'tool_result'; callId: string; output: string };

/** Codex v3 messages the harness sends back on the sideband. Anything else is ignored. */
export function readHarnessMessage(raw: string): HarnessCommand | null {
  const message = JSON.parse(raw) as {
    type?: unknown; channel?: unknown; content?: unknown; call_id?: unknown; output?: unknown;
  };
  if (message?.type === 'session.context.append' && message.channel === 'speakable' && Array.isArray(message.content)) {
    const text = message.content
      .filter((part): part is { type: string; text: string } =>
        Boolean(part) && typeof part === 'object' && (part as { type?: unknown }).type === 'input_text' &&
        typeof (part as { text?: unknown }).text === 'string')
      .map(part => part.text).join('');
    return text ? { type: 'speak', text } : null;
  }
  if (message?.type === 'delegation.function_call_output.create' && typeof message.call_id === 'string' &&
      typeof message.output === 'string')
    return { type: 'tool_result', callId: message.call_id, output: message.output };
  return null;
}

export class CodexSideband {
  constructor(private readonly upstream: VoiceUpstream, private readonly send: (json: string) => void) {}

  deliver(call: VoiceToolCall): void {
    this.send(delegationEvent(call));
  }

  fromHarness(raw: string): void {
    const command = readHarnessMessage(raw);
    if (!command) return;
    if (command.type === 'speak') this.upstream.speak(command.text);
    else this.upstream.toolResult(command.callId, command.output);
  }
}
