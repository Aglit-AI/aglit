type ExecuteJsActionArgs<Input> = {
  input: Input;
  executeJs: (
    input: Input
  ) => Promise<{ result?: unknown; consoleLogs?: unknown[]; error?: string }>;
};

export const runExecuteJsAction = async <Input>({
  input,
  executeJs,
}: ExecuteJsActionArgs<Input>): Promise<Record<string, unknown>> => {
  const jsResult = await executeJs(input);
  return {
    success: !jsResult.error,
    jsResult: jsResult.result,
    consoleLogs: jsResult.consoleLogs,
    error: jsResult.error,
  };
};
