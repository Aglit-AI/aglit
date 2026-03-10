type RunGoogleLoginAssist = (
  windowId: string,
  continueUrl: string
) => Promise<Record<string, unknown>>;

export const runGoogleLoginAssistAction = async (
  windowId: string,
  continueUrl: string,
  runGoogleLoginAssist: RunGoogleLoginAssist
) => runGoogleLoginAssist(windowId, continueUrl);
