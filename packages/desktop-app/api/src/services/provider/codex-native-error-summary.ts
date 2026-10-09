/** Only expose known failure categories; native diagnostics may include request data. */
export function codexNativeErrorSummary(error: { message?: unknown } | undefined): string {
  const message = typeof error?.message === 'string' ? error.message : '';
  if (/internal server error/i.test(message)) return 'Internal server error';
  if (/stream closed before response\.completed|stream_incomplete/i.test(message)) {
    return 'The model stream ended before completion';
  }
  if (/upstream_stream_error|stream disconnected before completion/i.test(message)) {
    return 'The model stream disconnected before completion';
  }
  if (/quota|usage limit|rate limit/i.test(message)) return 'Model quota or rate limit reached';
  if (/decrypt|encrypted content/i.test(message)) return 'The provider could not decrypt conversation state';
  return 'The model connection was interrupted';
}