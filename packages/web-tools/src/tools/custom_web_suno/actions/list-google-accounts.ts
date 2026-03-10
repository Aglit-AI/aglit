type RunListGoogleAccounts = (windowId: string, continueUrl: string) => Promise<unknown>;

export const runListGoogleAccountsAction = async (
  windowId: string,
  continueUrl: string | undefined,
  runListGoogleAccounts: RunListGoogleAccounts
) => runListGoogleAccounts(windowId, continueUrl || 'https://suno.com');
