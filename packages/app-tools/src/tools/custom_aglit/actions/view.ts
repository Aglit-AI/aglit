type ViewActionArgs<Input> = {
  input: Input;
  viewApp: (input: Input) => Promise<{
    windowId?: string;
    elements: unknown[];
    agents?: unknown[];
    indexPath?: string;
    indexUri?: string;
  }>;
};

export const runViewAction = async <Input>({
  input,
  viewApp,
}: ViewActionArgs<Input>): Promise<Record<string, unknown>> => {
  const viewResult = await viewApp(input);
  return {
    success: true,
    windowId: viewResult.windowId,
    elements: viewResult.elements.slice(0, 50),
    agents: viewResult.agents,
    indexPath: viewResult.indexPath,
    indexUri: viewResult.indexUri,
    elementCount: viewResult.elements.length,
  };
};
