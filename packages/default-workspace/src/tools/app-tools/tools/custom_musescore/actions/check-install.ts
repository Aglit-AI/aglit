type CheckInstallActionArgs<Input> = {
  input: Input;
  checkInstall: (input: Input) => Record<string, unknown>;
};

export const runCheckInstallAction = async <Input>({
  input,
  checkInstall,
}: CheckInstallActionArgs<Input>): Promise<Record<string, unknown>> => {
  return checkInstall(input);
};
