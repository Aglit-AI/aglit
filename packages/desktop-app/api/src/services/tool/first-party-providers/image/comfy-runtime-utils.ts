export const formatRunCommandPreview = (command: string, args: string[], cwd: string): string => {
  const quote = (value: string): string => {
    if (process.platform === 'win32') {
      return `"${value.replace(/\"/g, '\\\"')}"`;
    }
    return `'${value.replace(/'/g, "'\\''")}'`;
  };

  const rendered = [quote(command), ...args.map(arg => quote(arg))].join(' ');
  return `cd ${quote(cwd)} && ${rendered}`;
};
