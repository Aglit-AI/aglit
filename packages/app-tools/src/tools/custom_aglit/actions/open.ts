type OpenActionArgs<Input, OpenResult> = {
  input: Input;
  openApp: (input: Input) => Promise<OpenResult>;
};

export const runOpenAction = async <Input, OpenResult extends { windowId?: string }>({
  input,
  openApp,
}: OpenActionArgs<Input, OpenResult>): Promise<Record<string, unknown>> => {
  const openResult = await openApp(input);
  return {
    success: true,
    windowId: openResult.windowId,
  };
};
