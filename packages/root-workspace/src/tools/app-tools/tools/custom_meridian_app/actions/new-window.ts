type NewWindowResult = {
  windowId?: string;
  previousWindowId?: string;
};

type NewWindowActionArgs<Input> = {
  input: Input;
  openNewWindow: (input: Input) => Promise<NewWindowResult>;
};

export const runNewWindowAction = async <Input>({
  input,
  openNewWindow,
}: NewWindowActionArgs<Input>): Promise<Record<string, unknown>> => {
  const result = await openNewWindow(input);
  return {
    success: true,
    windowId: result.windowId,
    previousWindowId: result.previousWindowId,
  };
};
