type InstallMuseScoreActionArgs<Input> = {
  input: Input;
  installMuseScoreAction: (input: Input) => Promise<Record<string, unknown>>;
};

export const runInstallMusescoreAction = async <Input>({
  input,
  installMuseScoreAction,
}: InstallMuseScoreActionArgs<Input>): Promise<Record<string, unknown>> => {
  return await installMuseScoreAction(input);
};
