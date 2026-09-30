type ExportCsvResult = {
  csvData?: string;
  csvPath?: string;
  error?: string;
};

type ExportCsvActionArgs<Input> = {
  input: Input;
  exportCsv: (input: Input) => Promise<ExportCsvResult>;
};

export const runExportCsvAction = async <Input>({
  input,
  exportCsv,
}: ExportCsvActionArgs<Input>): Promise<Record<string, unknown>> => {
  const exportResult = await exportCsv(input);
  return {
    success: !!exportResult.csvPath && !exportResult.error?.includes('failed'),
    csvData: exportResult.csvData,
    csvPath: exportResult.csvPath,
    error: exportResult.error,
  };
};
