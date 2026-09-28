type OpenProjectActionArgs = {
  openProject: () => Promise<{ pid?: number; projectPath?: string }>;
};

export const runOpenProjectAction = async ({
  openProject,
}: OpenProjectActionArgs): Promise<Record<string, unknown>> => {
  const result = await openProject();
  return {
    opened: true,
    pid: result.pid,
    message: result.projectPath
      ? `Opened project in Kdenlive: ${result.projectPath}`
      : 'Opened project in Kdenlive.',
  };
};
