type CreateScaleActionArgs<Input> = {
  input: Input;
  createCmajorScale: (input: Input) => { scorePath: string };
};

export const runCreateCMajorScaleAction = async <Input>({
  input,
  createCmajorScale,
}: CreateScaleActionArgs<Input>): Promise<Record<string, unknown>> => {
  const { scorePath } = createCmajorScale(input);
  return {
    scorePath,
    message: `Generated C major scale MusicXML at ${scorePath}`,
  };
};
