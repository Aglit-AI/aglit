type RunGoogleLoginAssist = (
  windowId: string,
  continueUrl: string,
  forceRelogin: boolean
) => Promise<unknown>;

export const runGoogleLoginAssistAction = async (
  windowId: string,
  continueUrl: string | undefined,
  forceRelogin: boolean,
  runGoogleLoginAssist: RunGoogleLoginAssist
) => runGoogleLoginAssist(windowId, continueUrl || 'https://grok.com', forceRelogin);
