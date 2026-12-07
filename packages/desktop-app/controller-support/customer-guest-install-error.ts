/** Private diagnostics only: never send installer output to renderer state. */
export function redactCustomerGuestInstallError(value: unknown): string {
  if (typeof value !== 'string') return '';
  // Drop a possibly cut credential at the start of the bounded capture.
  let text = value.slice(-16384);
  if (value.length >= 16384) text = text.includes('\n') ? text.slice(text.indexOf('\n') + 1) : '';
  text = text.replace(/-----BEGIN [^-\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\r\n]*PRIVATE KEY-----|$)/g, '[redacted private key]');
  let redactNext = false;
  return text.split(/\r?\n/).map(raw => {
    const line = raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
    const sensitive = /(?:token|password|passwd|secret|authorization|credential|api[-_ ]?key|private[-_ ]?key|bearer|cookie)|(?:^|[^a-z])key(?:[^a-z]|$)|:\/\/[^\s/]+@|[?&][^\s=]+=[^\s&]+|[A-Za-z0-9_+\/-]{32,}/i.test(line);
    const redact = redactNext || sensitive;
    redactNext = sensitive && /[:=]\s*["']?\s*$/.test(line);
    return redact ? '[redacted sensitive installer output]' : line;
  }).join('\n').slice(-2000);
}
