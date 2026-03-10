type RunGoogleLoginAssist = (
  windowId: string,
  continueUrl: string
) => Promise<Record<string, string>>;

export const runGoogleLoginAssistAction = async (
  windowId: string,
  continueUrl: string,
  runGoogleLoginAssist: RunGoogleLoginAssist
) => runGoogleLoginAssist(windowId, continueUrl);
