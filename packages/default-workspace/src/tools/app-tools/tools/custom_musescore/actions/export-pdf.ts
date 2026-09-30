type ExportPdfActionArgs<Input> = {
  input: Input;
  exportPdf: (input: Input) => Promise<Record<string, unknown>>;
};

export const runExportPdfAction = async <Input>({
  input,
  exportPdf,
}: ExportPdfActionArgs<Input>): Promise<Record<string, unknown>> => {
  return await exportPdf(input);
};
