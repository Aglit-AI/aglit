/** Preserve authored tool presentation without turning compact results into large payloads. */
export function boundedPreviewPayload(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  try {
    return JSON.stringify(value).length <= 16_384
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}
