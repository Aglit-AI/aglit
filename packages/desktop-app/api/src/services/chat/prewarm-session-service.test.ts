/// <reference types="jest" />
/**
 * prewarm-session-service.test.ts
 *
 * Unit tests for prewarm session polling behavior.
 */

import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

import { waitForPrewarmAwaitingMessage } from './prewarm-awaiting-message';

const writeConfig = async (
  filePath: string,
  config: { awaitingUserMessage?: boolean; hiddenUntilUserMessage?: boolean }
): Promise<void> => {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(config, null, 2), 'utf-8');
};

describe('prewarm await polling', () => {
  let root: string;
  let configPath: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'aglit-prewarm-'));
    configPath = path.join(root, 'session-config.json');
  });

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  it('returns ready when awaitingUserMessage flips before timeout', async () => {
    await writeConfig(configPath, {
      awaitingUserMessage: false,
      hiddenUntilUserMessage: true,
    });

    const waiter = waitForPrewarmAwaitingMessage(configPath, {
      timeoutMs: 500,
      pollMs: 25,
    });

    await new Promise(resolve => setTimeout(resolve, 100));
    await writeConfig(configPath, {
      awaitingUserMessage: true,
      hiddenUntilUserMessage: true,
    });

    await expect(waiter).resolves.toMatchObject({ status: 'ready' });
  });

  it('returns claimed when hiddenUntilUserMessage is cleared', async () => {
    await writeConfig(configPath, {
      awaitingUserMessage: false,
      hiddenUntilUserMessage: false,
    });

    await expect(
      waitForPrewarmAwaitingMessage(configPath, { timeoutMs: 200, pollMs: 20 })
    ).resolves.toMatchObject({ status: 'claimed' });
  });

  it('returns timeout when awaitingUserMessage never becomes true', async () => {
    await writeConfig(configPath, {
      awaitingUserMessage: false,
      hiddenUntilUserMessage: true,
    });

    await expect(
      waitForPrewarmAwaitingMessage(configPath, { timeoutMs: 120, pollMs: 20 })
    ).resolves.toMatchObject({ status: 'timeout' });
  });
});
