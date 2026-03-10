export type GrokLoginState = {
  loggedOut: boolean;
  reason?: string;
};

export type ReadGrokLoginState = (windowId: string) => Promise<GrokLoginState>;

export const runCheckLoginAction = async (windowId: string, readLoginState: ReadGrokLoginState) => {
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
