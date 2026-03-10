import type { NetflixToolOutput } from '../shared/action-tool-types';

type ClickFirstTitle = (windowId: string) => Promise<NetflixToolOutput['data']>;

export const runPlayAction = async (windowId: string, clickFirstTitle: ClickFirstTitle) =>
  clickFirstTitle(windowId);
