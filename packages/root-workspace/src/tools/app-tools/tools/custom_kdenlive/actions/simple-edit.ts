type SimpleEditActionArgs = {
  simpleEdit: () => Promise<{
    outputPath?: string;
    message?: string;
    steps?: string[];
    warnings?: string[];
  }>;
};

export const runSimpleEditAction = async ({
  simpleEdit,
}: SimpleEditActionArgs): Promise<Record<string, unknown>> => {
  const edited = await simpleEdit();
  return {
    outputPath: edited.outputPath,
    message: edited.message,
    steps: edited.steps,
    warnings: edited.warnings,
  };
};
