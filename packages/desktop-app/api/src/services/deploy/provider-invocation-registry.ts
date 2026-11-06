import { promises as fs } from 'fs';
import * as path from 'path';

export type ProviderInvocationRecord = {
  filename: string;
  record: {
    streamId?: unknown;
    employeeId?: unknown;
    sessionId?: unknown;
    startTime?: unknown;
    pid?: unknown;
    ownerProcessPid?: unknown;
    status?: unknown;
  };
};

const READ_CONCURRENCY = 8;
const inFlight = new Map<string, Promise<ProviderInvocationRecord[]>>();

async function readRegistry(directory: string): Promise<ProviderInvocationRecord[]> {
  const filenames = (await fs.readdir(directory)).filter(name => name.endsWith('.json'));
  const records: ProviderInvocationRecord[] = [];
  for (let offset = 0; offset < filenames.length; offset += READ_CONCURRENCY) {
    const batch = await Promise.all(
      filenames.slice(offset, offset + READ_CONCURRENCY).map(async filename => {
        try {
          const record = JSON.parse(await fs.readFile(path.join(directory, filename), 'utf8'));
          return record && typeof record === 'object'
            ? ({ filename, record } as ProviderInvocationRecord)
            : null;
        } catch {
          // Concurrently removed or malformed records are not live invocations.
          return null;
        }
      })
    );
    for (const entry of batch) if (entry) records.push(entry);
  }
  return records;
}

/** Share outstanding disk work only. Every subsequent ownership check gets fresh records. */
export function readProviderInvocationRegistry(
  directory: string
): Promise<ProviderInvocationRecord[]> {
  const existing = inFlight.get(directory);
  if (existing) return existing;
  const pending = readRegistry(directory).finally(() => inFlight.delete(directory));
  inFlight.set(directory, pending);
  return pending;
}
