import { opendir, stat } from 'node:fs/promises';
import path from 'node:path';

// A timeout releases callers, not a blocked kernel read. Keep the settled
// timeout in the map until that read actually ends so retries cannot fill
// the filesystem thread pool. Never cache a successful check.
const probes = new Map<string, Promise<number | undefined>>();

async function inspect(directory: string): Promise<number | undefined> {
  const root = await stat(directory);
  if (!root.isDirectory() || root.dev === (await stat(path.dirname(directory))).dev) return;
  const handle = await opendir(directory, { bufferSize: 1 });
  try {
    await handle.read();
  } finally {
    await handle.close();
  }
  if ((await stat(directory)).dev === root.dev) return root.dev;
}

export function readableMacVolume(directory: string): Promise<number | undefined> {
  const existing = probes.get(directory);
  if (existing) return existing;
  const probe = new Promise<number | undefined>(resolve => {
    const timer = setTimeout(() => resolve(undefined), 10_000);
    void inspect(directory).then(value => {
      clearTimeout(timer);
      probes.delete(directory);
      resolve(value);
    }, () => {
      clearTimeout(timer);
      probes.delete(directory);
      resolve(undefined);
    });
  });
  probes.set(directory, probe);
  return probe;
}
