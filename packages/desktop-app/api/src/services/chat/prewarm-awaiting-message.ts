import * as fs from 'fs/promises';

export type PrewarmAwaitState = {
  status: 'ready' | 'claimed' | 'timeout';
  lastParsed: { awaitingUserMessage?: boolean; hiddenUntilUserMessage?: boolean } | null;
};

export async function waitForPrewarmAwaitingMessage(
  sessionConfigPath: string,
  options: { timeoutMs: number; pollMs: number }
): Promise<PrewarmAwaitState> {
  const timeoutMs = Math.max(0, options.timeoutMs);
  const pollMs = Math.max(10, options.pollMs);
  const deadline = Date.now() + timeoutMs;
  let lastParsed: { awaitingUserMessage?: boolean; hiddenUntilUserMessage?: boolean } | null = null;

  while (Date.now() < deadline) {
    const rawConfig = await fs.readFile(sessionConfigPath, 'utf-8');
    const parsed = JSON.parse(rawConfig) as {
      awaitingUserMessage?: boolean;
      hiddenUntilUserMessage?: boolean;
    };
    lastParsed = parsed;
    if (parsed.hiddenUntilUserMessage === false) {
      return { status: 'claimed', lastParsed };
    }
    if (parsed.awaitingUserMessage === true) {
      return { status: 'ready', lastParsed };
    }
    await new Promise(resolve => setTimeout(resolve, pollMs));
  }

  return { status: 'timeout', lastParsed };
}
