type OpenAppActionArgs = {
  openApp: () => Promise<{ appId?: string; windowId?: string }>;
};

export const runOpenAppAction = async ({
  openApp,
}: OpenAppActionArgs): Promise<Record<string, unknown>> => {
  const result = await openApp();
  return { appId: result.appId, windowId: result.windowId };
};
