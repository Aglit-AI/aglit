const escapeAttribute = (value: string): string =>
  value.replace(/[&<>"']/g, character => {
    const entities: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return entities[character];
  });

/** Native Android postUrl drops headers; a same-origin form supplies Origin normally. */
export function buildWebSessionSyncFormSource(uri: string, fields: URLSearchParams) {
  const origin = new URL(uri).origin;
  const inputs = Array.from(
    fields.entries(),
    ([name, value]) =>
      `<input type="hidden" name="${escapeAttribute(name)}" value="${escapeAttribute(value)}">`
  ).join('');
  return {
    uri,
    baseUrl: `${origin}/`,
    html: `<!doctype html><html><head><meta charset="utf-8"></head><body><form method="post" action="${escapeAttribute(uri)}">${inputs}</form><script>document.forms[0].submit()</script></body></html>`,
  };
}

/** iOS WebView supports a native POST with both an encoded body and headers. */
export function buildWebSessionSyncPostSource(uri: string, fields: URLSearchParams) {
  return {
    uri,
    method: 'POST' as const,
    body: fields.toString(),
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: new URL(uri).origin,
      'X-Aglit-Mobile-Client': '1',
    },
  };
}
