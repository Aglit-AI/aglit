export interface SessionResourceReference {
  employeeId: string;
  sessionId: string;
  streamId: string;
  deviceId?: string;
}

/** A reference, never an authorization grant or a request to create a resource. */
export function parseSessionResourceUri(uri: string): SessionResourceReference | null {
  const match =
    /^\/session-resources\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)(?:\?deviceId=([^&#?]+))?$/.exec(uri);
  if (!match) return null;
  try {
    const values = match
      .slice(1)
      .filter((value): value is string => value !== undefined)
      .map(decodeURIComponent);
    if (
      values.some(
        value =>
          !value.trim() ||
          value === '.' ||
          value === '..' ||
          /[\/\\\u0000-\u001f\u007f]/.test(value)
      )
    )
      return null;
    return {
      employeeId: values[0],
      sessionId: values[1],
      streamId: values[2],
      ...(values[3] ? { deviceId: values[3] } : {}),
    };
  } catch {
    return null;
  }
}
