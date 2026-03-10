import type { MeridianAutomationTrace } from '../shared/action-tool-types';

type PerformDownload = () => Promise<{ trace: MeridianAutomationTrace; downloadStarted: boolean }>;

export const runDownloadAction = async (performDownload: PerformDownload) => performDownload();
