type OpenAppActionArgs<Input> = {
  input: Input;
  openMuseScore: (input: Input) => Promise<{ executablePath?: string; message: string }>;
};

export const runOpenAppAction = async <Input>({
  input,
  openMuseScore,
}: OpenAppActionArgs<Input>): Promise<Record<string, unknown>> => {
  const result = await openMuseScore(input);
  return {
    installed: true,
    executablePath: result.executablePath,
    message: result.message,
  };
};
