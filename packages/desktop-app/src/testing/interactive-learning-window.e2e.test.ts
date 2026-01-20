/**
 * E2E test for Speech to Text Debugging window.
 *
 * Run with:
 *   npx tsx packages/desktop-app/src/testing/interactive-learning-window.e2e.test.ts
 */

import fs from 'fs';
import path from 'path';
import { launchDesktopApp, waitForCondition } from './desktop-app-e2e';

const TEST_TRANSCRIPT = 'This is a test';

const appendFrame = async (framesPath: string) => {
  fs.mkdirSync(path.dirname(framesPath), { recursive: true });
  const payload = {
    timestamp: Date.now(),
    sessionId: 'e2e-session',
    transcript: TEST_TRANSCRIPT,
    audioPath: '/tmp/voice-e2e.wav',
    source: 'voice',
  };
  fs.appendFileSync(framesPath, `${JSON.stringify(payload)}\n`, 'utf8');
};

const resolveFramesPath = (userDataRoot: string) => {
  const logsRoot =
    path.basename(userDataRoot) === 'logs' ? userDataRoot : path.join(userDataRoot, 'logs');
  return path.join(logsRoot, 'voice-learning', 'frames.jsonl');
};

async function run(): Promise<void> {
  console.log('\n🧪 Speech to Text Debugging Window E2E\n');
  const launch = await launchDesktopApp({
    extraEnv: {
      AGLIT_INTERACTIVE_LEARNING_ENABLED: '1',
      AGLIT_SAVE_VOICE_DEBUG: '1',
    },
  });

  const framesPath = resolveFramesPath(launch.userDataRoot);
  await appendFrame(framesPath);

  const mainWindow = await launch.app.firstWindow();
  await mainWindow.waitForLoadState('domcontentloaded');

  await mainWindow.evaluate(async () => {
    await window.electronAPI?.invoke?.('interactive-learning:open', {});
  });

  let learningPage: typeof mainWindow | null = null;
  await waitForCondition(
    async () => {
      const windows = launch.app.windows();
      const match = windows.find(win => win.url().includes('interactive-learning'));
      if (match) {
        learningPage = match;
        return true;
      }
      return false;
    },
    15000,
    250
  );

  if (!learningPage) {
    throw new Error('Speech to Text Debugging window not found');
  }
  await learningPage.waitForLoadState('domcontentloaded');

  await waitForCondition(
    async () => {
      const text = await learningPage.textContent('body');
      return Boolean(text?.includes(TEST_TRANSCRIPT));
    },
    15000,
    250
  );

  console.log('✅ Speech to Text Debugging window shows transcript');

  const child = launch.app.process();
  if (child && !child.killed) {
    child.kill('SIGKILL');
  }
  process.exit(0);
}

run().catch(error => {
  console.error('❌ Speech to Text Debugging E2E failed:', error);
  process.exit(1);
});
