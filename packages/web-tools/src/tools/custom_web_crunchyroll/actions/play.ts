import type { CrunchyrollToolOutput } from '../shared/action-tool-types';

type ClickFirstResult = (windowId: string) => Promise<CrunchyrollToolOutput['data']>;

export const runPlayAction = async (windowId: string, clickFirstResult: ClickFirstResult) =>
  clickFirstResult(windowId);
