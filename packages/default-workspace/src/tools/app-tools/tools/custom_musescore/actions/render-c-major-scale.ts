type RenderScaleActionArgs<Input> = {
  input: Input;
  renderCMajorScale: (input: Input) => Promise<Record<string, unknown>>;
};

export const runRenderCMajorScaleAction = async <Input>({
  input,
  renderCMajorScale,
}: RenderScaleActionArgs<Input>): Promise<Record<string, unknown>> => {
  return await renderCMajorScale(input);
};
