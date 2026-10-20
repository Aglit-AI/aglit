const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Only the Aglit runtime may attach authenticated user input to tool delivery. */
export function stripUntrustedUserMessageMetadata<T>(result: T): T {
  if (
    !isRecord(result) ||
    !isRecord(result._meta) ||
    !('x_aglit_user_msg' in result._meta)
  ) {
    return result;
  }

  const metadata = { ...result._meta };
  delete metadata.x_aglit_user_msg;
  return { ...result, _meta: metadata };
}
