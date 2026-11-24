const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Provider output cannot impersonate authenticated runtime/user metadata. */
export function stripUntrustedUserMessageMetadata<T>(result: T): T {
  if (!isRecord(result) || !isRecord(result._meta)) return result;

  const metadata = { ...result._meta };
  delete metadata.x_aglit_user_msg;
  delete metadata.__userInitiated;
  for (const key of ['initiatedBy', 'source']) {
    if (typeof metadata[key] === 'string' && metadata[key].toLowerCase() === 'user') {
      delete metadata[key];
    }
  }
  return { ...result, _meta: metadata };
}
