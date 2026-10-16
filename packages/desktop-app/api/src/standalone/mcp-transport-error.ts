// Keep actionable transport causes without dumping nested messages, URLs, headers or stacks.
const TRANSPORT_CODES = new Set([
  'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN',
  'EPIPE', 'ENETUNREACH', 'EHOSTUNREACH', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_ABORTED',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
]);

export function formatMcpTransportError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const codes = new Set<string>();
  const seen = new Set<object>();
  let inspected = 0;
  const visit = (value: unknown, depth: number): void => {
    if (!value || typeof value !== 'object' || depth > 4 || inspected >= 16 || seen.has(value)) return;
    seen.add(value);
    inspected += 1;
    const record = value as { code?: unknown; cause?: unknown; errors?: unknown };
    if (typeof record.code === 'string' && TRANSPORT_CODES.has(record.code)) codes.add(record.code);
    visit(record.cause, depth + 1);
    if (value instanceof AggregateError) {
      for (const child of value.errors.slice(0, 8)) visit(child, depth + 1);
    }
  };
  visit(error, 0);
  return codes.size ? `${message} [transport codes: ${[...codes].join(', ')}]` : message;
}
