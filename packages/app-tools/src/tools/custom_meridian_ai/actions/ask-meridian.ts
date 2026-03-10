type AskMeridianActionArgs<Input, Output> = {
  input: Input;
  askMeridian: (input: Input) => Promise<Output>;
};

export const runAskMeridianAction = async <Input, Output>({
  input,
  askMeridian,
}: AskMeridianActionArgs<Input, Output>): Promise<Output> => {
  return await askMeridian(input);
};
