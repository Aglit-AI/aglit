/** A closed launching terminal must not crash an otherwise healthy desktop runtime. */
export function isDetachedConsoleError(error: unknown): boolean {
  const failure = error as NodeJS.ErrnoException | undefined;
  return (
    failure?.code === 'EPIPE' ||
    failure?.code === 'ERR_STREAM_DESTROYED' ||
    (failure?.code === 'EIO' && (failure.syscall === 'write' || failure.syscall === 'writev'))
  );
}

const methods = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const;
type OutputConsole = Pick<Console, (typeof methods)[number]>;

export function protectConsoleOutput(
  target: OutputConsole = console,
  streams: NodeJS.WritableStream[] = [process.stdout, process.stderr]
): () => void {
  const originals = methods.map(method => target[method]);
  for (const [index, method] of methods.entries()) {
    target[method] = (...args: unknown[]) => {
      try {
        originals[index].apply(target, args);
      } catch (error) {
        if (!isDetachedConsoleError(error)) throw error;
      }
    };
  }
  const onError = (error: Error): void => {
    if (!isDetachedConsoleError(error)) throw error;
  };
  for (const stream of streams) stream.on('error', onError);
  return () => {
    methods.forEach((method, index) => {
      target[method] = originals[index];
    });
    for (const stream of streams) stream.removeListener('error', onError);
  };
}
