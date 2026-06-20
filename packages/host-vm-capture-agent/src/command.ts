import { execFile } from 'node:child_process';

export type CommandResult = {
  stdout: string;
  stderr: string;
};

export const runCommand = (
  command: string,
  args: string[],
  options: { timeoutMs?: number; encoding?: BufferEncoding | 'buffer' } = {}
): Promise<CommandResult & { buffer?: Buffer }> =>
  new Promise((resolve, reject) => {
    const child = execFile(
      command,
      args,
      {
        timeout: options.timeoutMs,
        maxBuffer: 32 * 1024 * 1024,
        encoding: options.encoding === 'buffer' ? 'buffer' : (options.encoding ?? 'utf8'),
      },
      (error, stdout, stderr) => {
        if (error) {
          const message = stderr ? String(stderr) : error.message;
          reject(new Error(message));
          return;
        }
        if (Buffer.isBuffer(stdout)) {
          resolve({ stdout: '', stderr: String(stderr || ''), buffer: stdout });
          return;
        }
        resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    );
    child.stdin?.end();
  });

export const commandExists = async (command: string): Promise<boolean> => {
  try {
    await runCommand(process.platform === 'win32' ? 'where.exe' : '/usr/bin/env', [
      process.platform === 'win32' ? command : 'bash',
      ...(process.platform === 'win32' ? [] : ['-lc', `command -v ${shellQuote(command)}`]),
    ]);
    return true;
  } catch {
    return false;
  }
};

export const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;
