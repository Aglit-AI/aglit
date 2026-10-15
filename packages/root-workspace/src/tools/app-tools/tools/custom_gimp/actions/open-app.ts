type OpenAppArgs = {
  resolveGimpExecutable: () => string | undefined;
  openGimpApp: (executablePath: string) => Promise<void>;
};

export const runOpenAppAction = async ({
  resolveGimpExecutable,
  openGimpApp,
}: OpenAppArgs): Promise<Record<string, unknown>> => {
  const executablePath = resolveGimpExecutable();
  if (!executablePath) {
    throw new Error('GIMP is not installed. Run action=install first.');
  }

  await openGimpApp(executablePath);
  return {
    installed: true,
    executablePath,
    message: 'Opened GIMP application.',
  };
};
