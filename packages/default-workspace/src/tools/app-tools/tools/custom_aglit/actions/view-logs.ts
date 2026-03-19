type ViewLogsActionArgs<Input> = {
  input: Input;
  viewLogs: (input: Input) => Promise<{ logs?: unknown[]; rawText?: string; error?: string }>;
};

export const runViewLogsAction = async <Input>({
  input,
  viewLogs,
}: ViewLogsActionArgs<Input>): Promise<Record<string, unknown>> => {
  const logsResult = await viewLogs(input);
  return {
    success: !logsResult.error,
    logs: logsResult.logs,
    rawText: logsResult.rawText,
    error: logsResult.error,
  };
};
