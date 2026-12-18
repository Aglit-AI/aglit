// Only app-owned messages and standard protocol errors can be sent as diagnostics.
// Never forward a provider body, stack, account label or arbitrary exception text.
// Match inside a wrapper (including a gateway's HTML), but return only the match.
const appErrors = [
  'Account or selected device changed while loading models.',
  'Model account owner sign-in required',
  'Model account owner required',
  'Connected account model catalog unavailable',
  'Connect an account with a verified model catalog to use this provider through Codex',
  'Model account changed',
  'Failed to establish remote session.',
  'Model catalog unavailable',
  'Model operation unavailable',
  'Model catalog response too large',
  'Invalid model catalog',
  'Invalid or unknown model proxy input',
  'Agent unavailable',
  'Selected model is unavailable for the enrolled team',
  'Selected account model unavailable',
  'Connected account model required',
  'Could not save chat model settings.',
  'WebRTC signaling stream unavailable',
];

const networkError = /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|EPIPE|ENOSPC|EACCES|EPERM|ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_CLOSED|ERR_CONNECTION_RESET|ERR_CONNECTION_REFUSED|ERR_NAME_NOT_RESOLVED|ERR_TIMED_OUT)\b/;
const webError = /\b(?:Failed to fetch dynamically imported module|Failed to fetch|Network request failed|NetworkError when attempting to fetch resource|Load failed|The operation was aborted|The operation timed out|Quota exceeded|Rate limit exceeded|Too many requests|Bad Gateway|Service Unavailable|Gateway Timeout|Internal Server Error|Unauthorized|Forbidden)\b/i;
const statusError = /\b(?:HTTP(?:\/[12](?:\.\d)?)?\s+|status(?: code)?[ :]+)([45]\d{2})\b|\b([45]\d{2})\s+(?:Bad Gateway|Service Unavailable|Gateway Timeout|Internal Server Error|Unauthorized|Forbidden|Too Many Requests|Not Found|Request Timeout|Bad Request)\b/i;

// Prefer the real underlying failure over an outer "provider error" wrapper.
export function diagnosticMessage(...causes: unknown[]): string | undefined {
  for (const cause of causes) {
    if (typeof cause !== 'string' || !cause) continue;
    const text = cause.slice(0, 4096);
    const appError = appErrors.find(message => text.includes(message));
    if (appError) return appError;
    const status = statusError.exec(text);
    const code = status?.[1] ?? status?.[2];
    const detail = networkError.exec(text)?.[0] ?? webError.exec(text)?.[0];
    if (code) return detail ? 'HTTP ' + code + ' ' + detail : 'HTTP ' + code;
    if (detail) return detail;
    const runtime = /\b(?:TypeError|RangeError|ReferenceError|SyntaxError): (?:Cannot read properties of (?:undefined|null)|Maximum call stack size exceeded|Invalid time value|Failed to execute 'fetch' on 'Window'|Unexpected end of JSON input)(?!\w)/.exec(text);
    if (runtime) return runtime[0];
  }
}
