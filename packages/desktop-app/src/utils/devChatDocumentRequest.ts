/** Keep browser navigation on the renderer; JSON/SSE chat calls stay on the API. */
export function devChatDocumentRequest(request: {
  method?: string;
  headers: { accept?: string };
}): string | undefined {
  return request.method === 'GET' &&
    request.headers.accept?.split(',').some(value => value.trim().split(';')[0] === 'text/html')
    ? '/index.html'
    : undefined;
}
