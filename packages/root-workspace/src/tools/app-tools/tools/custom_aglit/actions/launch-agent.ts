type LaunchAgentActionArgs<Input> = {
  input: Input;
  launchAgent: (
    input: Input
  ) => Promise<{ success: boolean; name?: string; id?: string; error?: string }>;
};

export const runLaunchAgentAction = async <Input>({
  input,
  launchAgent,
}: LaunchAgentActionArgs<Input>): Promise<Record<string, unknown>> => {
  const launchResult = await launchAgent(input);
  return {
    success: launchResult.success,
    launchedAgent: launchResult.success
      ? { name: launchResult.name, id: launchResult.id }
      : undefined,
    error: launchResult.error,
  };
};
