import type { YoutubeToolOutput } from '../shared/action-tool-types';

type RunGoogleLoginAssist = (
  windowId: string,
  continueUrl: string
) => Promise<YoutubeToolOutput['data']>;

export const runGoogleLoginAssistAction = async (
  windowId: string,
  continueUrl: string,
  runGoogleLoginAssist: RunGoogleLoginAssist
) => runGoogleLoginAssist(windowId, continueUrl);
