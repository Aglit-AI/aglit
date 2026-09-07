export interface SessionResourceReference {
  agentId: string;
  sessionId: string;
  streamId: string;
}

/** A reference, never an authorization grant or a request to create a resource. */
export function parseSessionResourceUri(uri: string): SessionResourceReference | null {
  const match = /^\/session-resources\/([^/?#]+)\/([^/?#]+)\/([^/?#]+)$/.exec(uri);
  if (!match) return null;
  try {
    const values = match.slice(1).map(decodeURIComponent);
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
    return { agentId: values[0], sessionId: values[1], streamId: values[2] };
  } catch {
    return null;
  }
}
