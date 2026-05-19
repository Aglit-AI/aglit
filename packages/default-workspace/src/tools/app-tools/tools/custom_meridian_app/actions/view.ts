type ViewResult = {
  windowId?: string;
  screenshotPath?: string;
  screenshotSessionAssetUri?: string;
  inspectionSummary?: string;
};

type ViewActionArgs<Input> = {
  input: Input;
  viewApp: (input: Input) => Promise<ViewResult>;
};

export const runViewAction = async <Input>({
  input,
  viewApp,
}: ViewActionArgs<Input>): Promise<Record<string, unknown>> => {
  const viewResult = await viewApp(input);
  return {
    success: true,
    windowId: viewResult.windowId,
    screenshotPath: viewResult.screenshotPath,
    screenshotSessionAssetUri: viewResult.screenshotSessionAssetUri,
    inspectionSummary: viewResult.inspectionSummary,
  };
};
