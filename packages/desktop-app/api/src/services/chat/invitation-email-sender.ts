// Release scans name this path as the reviewed source of the Gmail send address
// (scripts/deploy/public-technical-literal-provenance.json), so the helper stays here.
/** Send an already-authorized MIME message through the current Gmail account. */
export function postGmailMessage(
  accessToken: string,
  mime: string,
  timeoutMs: number,
  request: typeof fetch = fetch
): Promise<Response> {
  return request('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: Buffer.from(mime, 'utf8').toString('base64url') }),
    signal: AbortSignal.timeout(timeoutMs),
  });
}
