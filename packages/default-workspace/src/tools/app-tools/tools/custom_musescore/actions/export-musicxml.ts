type ExportMusicXmlActionArgs<Input> = {
  input: Input;
  exportMusicXmlAction: (input: Input) => Promise<Record<string, unknown>>;
};

export const runExportMusicxmlAction = async <Input>({
  input,
  exportMusicXmlAction,
}: ExportMusicXmlActionArgs<Input>): Promise<Record<string, unknown>> => {
  return await exportMusicXmlAction(input);
};
