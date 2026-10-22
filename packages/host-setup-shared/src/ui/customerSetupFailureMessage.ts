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
  const memory = 'Not enough memory to start this mini computer. Shut down or reduce another mini computer first.';
  if (matches(memory)) return memory;
  if (matches('Unable to check mini computer memory use') ||
      matches('Unable to check a running mini computer’s memory use'))
    return 'Couldn’t check available memory. Try again after other mini computers finish starting.';

  const codex = 'Install the official Codex app in Applications before signing in';
  if (matches(codex)) return codex;
  if (matches('Provider sign-in did not complete'))
    return 'Sign-in didn’t finish. Complete your provider login, then try connecting again.';
  return 'Setup couldn’t finish. Try again.';
}
