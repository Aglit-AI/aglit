const normalizeWindowsPath = (value: string): string =>
  value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

/** Match only Electron helpers belonging to one retired generation's private profile. */
export const isGenerationElectronHelperCommand = (
  command: string,
  generationProfilePath: string
): boolean => {
  if (!/aglit ai\.exe/i.test(command) || !/(?:^|\s)--type=\S+/i.test(command)) {
    return false;
  }
  const userDataArg = /(?:^|\s)--user-data-dir=(?:"([^"]+)"|(\S+))/i.exec(command);
  const userDataDir = userDataArg?.[1] ?? userDataArg?.[2];
  return Boolean(
    userDataDir && normalizeWindowsPath(userDataDir) === normalizeWindowsPath(generationProfilePath)
  );
};
