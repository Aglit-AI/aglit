const callBackend = 'https://chatgpt.com/backend-api/codex';

/** Untranslated ChatGPT call. The broker forwards the SDP body unchanged. */
export function openAiRealtimeCallUrl(search: string): string {
  return callBackend + '/realtime/calls' + search;
}

export function openAiCallId(location: string): string | undefined {
  return new URL(location, callBackend).pathname.split('/').filter(Boolean).pop();
}

/** Codex v3 live socket, or the older call_id sideband. Bytes are not rewritten. */
export function openAiSidebandUrl(id: string, search: string, live: boolean): string {
  return live
    ? 'wss://api.openai.com/v1/live/' + encodeURIComponent(id) + search
    : 'wss://api.openai.com/v1/realtime' + search;
}
