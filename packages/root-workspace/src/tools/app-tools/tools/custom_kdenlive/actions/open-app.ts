type OpenAppActionArgs = {
  openApp: () => Promise<{ pid?: number }>;
};

export const runOpenAppAction = async ({
  openApp,
}: OpenAppActionArgs): Promise<Record<string, unknown>> => {
  const result = await openApp();
  return {
    opened: true,
    pid: result.pid,
    message: 'Opened Kdenlive.',
  };
};
