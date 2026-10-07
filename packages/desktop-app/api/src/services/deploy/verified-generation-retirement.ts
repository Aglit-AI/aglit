import * as fs from 'fs';
import * as net from 'net';

class GenerationPortListeningError extends Error {}

/** A closed listener is evidence only after an explicit connection refusal. */
export async function assertGenerationPortClosed(port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const finish = (error?: Error): void => {
      socket.destroy();
      error ? reject(error) : resolve();
    };
    socket.once('connect', () =>
      finish(new GenerationPortListeningError(`Retired generation still listens on ${port}`))
    );
    socket.once('error', error => {
      finish((error as NodeJS.ErrnoException).code === 'ECONNREFUSED' ? undefined : error);
    });
    socket.setTimeout(1_500, () => finish(new Error(`Cannot verify retired listener ${port}`)));
  });
}

/** A reused listener must freshly identify a different, known live generation. */
export async function assertGenerationPortRetired(
  port: number,
  verifyReplacement: () => Promise<boolean>
): Promise<void> {
  try {
    await assertGenerationPortClosed(port);
  } catch (error) {
    if (error instanceof GenerationPortListeningError && (await verifyReplacement())) return;
    throw error;
  }
}

export async function assertGenerationPathDeleted(target: string): Promise<void> {
  try {
    await fs.promises.lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  throw new Error(`Retired generation path still exists: ${target}`);
}

/** Poll ordinary drain; never turn a deploy deadline into forced provider termination. */
export async function waitForVerifiedGenerationRetirement(input: {
  reap: () => Promise<void>;
  pending: () => string[];
  assertActive: () => void;
  timeoutMs: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<void> {
  const clock = input.now ?? Date.now;
  const sleep = input.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const deadline = clock() + input.timeoutMs;
  for (;;) {
    input.assertActive();
    await input.reap();
    input.assertActive();
    const pending = input.pending();
    if (pending.length === 0) return;
    const remaining = deadline - clock();
    if (remaining <= 0) {
      throw new Error(`Generation cleanup incomplete; drain retained: ${pending.join(', ')}`);
    }
    await sleep(Math.min(1_000, remaining));
  }
}
