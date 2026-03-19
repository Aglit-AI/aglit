type ViewAppActionArgs = {
  viewApp: () => Promise<{ appId?: string; view?: unknown }>;
};

export const runViewAppAction = async ({
  viewApp,
}: ViewAppActionArgs): Promise<Record<string, unknown>> => {
  const result = await viewApp();
  return { appId: result.appId, view: result.view };
};
