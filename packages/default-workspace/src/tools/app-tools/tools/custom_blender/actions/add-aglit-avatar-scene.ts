type ScriptActionArgs = {
  runScript: () => Promise<{
    filePath?: string;
    outputPath?: string;
    exportPath?: string;
    objects?: unknown[];
    assets?: unknown;
    message?: string;
  }>;
};

const runScriptAction = async ({
  runScript,
}: ScriptActionArgs): Promise<Record<string, unknown>> => {
  const result = await runScript();
  return {
    filePath: result.filePath,
    outputPath: result.outputPath,
    exportPath: result.exportPath,
    objects: result.objects,
    assets: result.assets,
    message: result.message,
  };
};

export const runAddAglitAvatarSceneAction = async (
  args: ScriptActionArgs
): Promise<Record<string, unknown>> => {
  return await runScriptAction(args);
};
