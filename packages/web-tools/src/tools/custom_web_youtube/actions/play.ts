import type { YoutubeToolOutput } from '../shared/action-tool-types';

type ClickFirstVideo = (windowId: string) => Promise<YoutubeToolOutput['data']>;

export const runPlayAction = async (windowId: string, clickFirstVideo: ClickFirstVideo) =>
  clickFirstVideo(windowId);
