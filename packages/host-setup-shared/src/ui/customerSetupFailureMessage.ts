/** Only known public setup failures cross into the user-facing message. */
export function customerSetupFailureMessage(failure: unknown): string {
  const message = failure instanceof Error ? failure.message : '';
  const matches = (expected: string) => message === expected || message.endsWith(`: ${expected}`);
  if (matches('More Mac storage is needed to download and prepare this mini computer') ||
      matches('More Mac storage is needed to continue setup'))
    return 'Your Mac needs more free storage to prepare your mini computer. Free up space, then try again.';
  const download = 'The macOS download was interrupted. Retry setup to resume.';
  if (matches(download)) return download;
  const windowsDownload = 'Microsoft requires a browser download. Open Microsoft download, then choose Use downloaded Windows.';
  if (matches(windowsDownload)) return windowsDownload;
  const terms = 'Current computer setup license acceptance required';
  if (matches(terms) || matches('Accept the computer setup license terms first')) return 'Review and accept the software license terms for this mini computer, then try again.';
  const codex = 'Install the official Codex app in Applications before signing in';
  if (matches(codex)) return codex;
  return 'This setup step could not finish. Check the native window and try again.';
}
