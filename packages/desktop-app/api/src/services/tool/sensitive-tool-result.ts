/** A result marked `_meta.sensitive` carries a secret for its direct caller,
 * such as a phone passcode or a credential shared between team computers.
 * Anything kept or shown afterwards (the chat timeline, viewer events, history
 * reads) gets this copy, which has the secret fields removed. */
const SECRET_KEYS = new Set(['password', 'passcode', 'pin', 'secret']);

function strip(value: unknown, depth = 0): unknown {
  if (!value || typeof value !== 'object' || depth > 8) return value;
  if (Array.isArray(value)) return value.map(item => strip(item, depth + 1));
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !SECRET_KEYS.has(key.toLowerCase()))
    .map(([key, item]) => [key, strip(item, depth + 1)]));
}

export function withoutSecretFields<T>(result: T): T {
  if (!result || typeof result !== 'object' ||
      (result as { _meta?: { sensitive?: unknown } })._meta?.sensitive !== true) return result;
  const copy = strip(result) as Record<string, unknown>;
  if (Array.isArray(copy.content)) {
    copy.content = copy.content.map((item: unknown) => {
      const entry = item as { type?: unknown; text?: unknown };
      if (entry?.type !== 'text' || typeof entry.text !== 'string') return item;
      // Secret-bearing results are JSON. Text that is not JSON is replaced whole.
      try { return { ...entry, text: JSON.stringify(strip(JSON.parse(entry.text))) }; }
      catch { return { ...entry, text: 'A saved secret was returned to the caller and is not kept in this record.' }; }
    });
  }
  return copy as T;
}
