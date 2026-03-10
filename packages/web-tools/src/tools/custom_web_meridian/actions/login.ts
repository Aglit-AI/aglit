import type { MeridianAutomationTrace } from '../shared/action-tool-types';

type PerformLogin = () => Promise<{ trace: MeridianAutomationTrace; loggedIn: boolean }>;

export const runLoginAction = async (performLogin: PerformLogin) => performLogin();
