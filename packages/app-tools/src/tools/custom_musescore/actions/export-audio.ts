type ExportAudioActionArgs<Input> = {
  input: Input;
  exportAudio: (input: Input) => Promise<Record<string, unknown>>;
};

export const runExportAudioAction = async <Input>({
  input,
  exportAudio,
}: ExportAudioActionArgs<Input>): Promise<Record<string, unknown>> => {
  return await exportAudio(input);
};
