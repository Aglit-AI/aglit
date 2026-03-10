export type GeminiLoginState = {
  loggedOut: boolean;
  reason?: string;
};

export type ReadGeminiLoginState = (windowId: string) => Promise<GeminiLoginState>;

export const runCheckLoginAction = async (
  windowId: string,
  readLoginState: ReadGeminiLoginState
) => {
  const loginState = await readLoginState(windowId).catch(() => ({
    loggedOut: false,
    reason: 'login_state_unavailable',
  }));
  return {
    loggedOut: loginState.loggedOut,
    loginReason: loginState.reason || null,
    ready: !loginState.loggedOut,
    needsLogin: loginState.loggedOut,
  };
};
