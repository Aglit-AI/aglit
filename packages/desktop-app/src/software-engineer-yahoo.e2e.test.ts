import fs from 'fs';
import path from 'path';
import os from 'os';
import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test';

const repoRoot = path.resolve(__dirname, '..', '..');
const artifactsDir = path.join(
  repoRoot,
  'packages',
  'desktop-app',
  'test-results',
  'software-engineer-yahoo'
);

interface LoggedNetworkEntry {
  status: number;
  method: string;
  url: string;
}

const collectConsoleLogs = (page: Page, logs: string[]) => {
  page.on('console', message => {
    const args = message.args().map(arg => arg.toString()).join(' | ');
    logs.push(`[${message.type()}] ${message.text()}${args ? ` :: ${args}` : ''}`);
  });

  page.on('pageerror', error => {
    logs.push(`[pageerror] ${error.message}\n${error.stack ?? ''}`);
  });
};

const collectNetworkLogs = (page: Page, logs: LoggedNetworkEntry[]) => {
  page.on('response', response => {
    const request = response.request();
    logs.push({
      status: response.status(),
      method: request.method(),
      url: request.url(),
    });
  });
};

interface LaunchResult {
  app: ElectronApplication;
  mainLogs: {
    stdout: string[];
    stderr: string[];
  };
  userDataRoot: string;
}

const launchDesktopApp = async (): Promise<LaunchResult> => {
  const isWindows = process.platform === 'win32';
  const binaryName = isWindows ? 'electron.cmd' : 'electron';

  const candidateBinaries = [
    path.join(repoRoot, 'node_modules', '.bin', binaryName),
    path.join(repoRoot, 'packages', 'desktop-app', 'node_modules', '.bin', binaryName),
  ];

  const electronBinary = candidateBinaries.find(candidate => fs.existsSync(candidate));

  if (!electronBinary) {
    throw new Error(
      `Electron binary not found. Checked:${candidateBinaries
        .map(candidate => `\n  - ${candidate}`)
        .join('')}`
    );
  }

  const mainEntry = path.resolve(
    repoRoot,
    'packages',
    'desktop-app',
    'dist-electron',
    'desktop-app',
    'electron',
    'main.js'
  );

  if (!fs.existsSync(mainEntry)) {
    throw new Error(
      [
        'Desktop app main bundle not found.',
        'Run `pnpm run build:electron --workspace=@aglit-ai/desktop-app` before executing this test.'
      ].join(' ')
    );
  }

  const serverPort = 55000 + Math.floor(Math.random() * 1000);
  const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'aglit-e2e-yahoo-'));
  const instanceLabel = `playwright-yahoo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const mainLogs = {
    stdout: [] as string[],
    stderr: [] as string[],
  };

  const app = await electron.launch({
    executablePath: electronBinary,
    args: [mainEntry],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      AGLIT_SUPPRESS_STORAGE_LOGS: '1',
      AGLIT_SKIP_DEFAULT_AGENT_VERSIONS: '1',
      AGLIT_SKIP_SETUP: 'true',
      AGLIT_USER_DATA_PATH: userDataRoot,
      SERVER_PORT: String(serverPort),
      PLAYWRIGHT_CONTROLLED: '1',
      AGLIT_INSTANCE_LABEL: instanceLabel,
    },
  });

  const child = app.process();
  child.stdout?.on('data', data => {
    const text = data.toString();
    console.log(`[main] ${text.trimEnd()}`);
    mainLogs.stdout.push(text);
  });
  child.stderr?.on('data', data => {
    const text = data.toString();
    console.error(`[main:error] ${text.trimEnd()}`);
    mainLogs.stderr.push(text);
  });

  return { app, mainLogs, userDataRoot };
};

test.describe('Electron Desktop App – Software Engineer Yahoo Flow', () => {
  test.setTimeout(180_000);

  test('launch Software Engineer workflow and capture logs', async ({}, testInfo) => {
    const consoleLogs: string[] = [];
    const networkLogs: LoggedNetworkEntry[] = [];

    if (!fs.existsSync(artifactsDir)) {
      fs.mkdirSync(artifactsDir, { recursive: true });
    }

    const { app: electronApp, mainLogs } = await launchDesktopApp();
    try {
      const window = await electronApp.firstWindow();

      collectConsoleLogs(window, consoleLogs);
      collectNetworkLogs(window, networkLogs);

      await window.waitForLoadState('domcontentloaded');

      // Give the UI a moment to settle.
      await window.waitForTimeout(2000);

      const softwareEngineerCard = window
        .locator('article')
        .filter({ hasText: 'Software Engineer' })
        .first();

      await expect(softwareEngineerCard).toBeVisible({ timeout: 15_000 });

      const launchButton = softwareEngineerCard.locator('button:has-text("Launch")');
      await launchButton.click();

      const followupInput = window.locator('textarea[placeholder*="Ask"]');
      await expect(followupInput).toBeVisible({ timeout: 20_000 });

      const instructions =
        'Open https://www.yahoo.com, click the first trending article, and report the first console log entry, the first network request, and a short summary of the article.';

      await followupInput.fill(instructions);
      await followupInput.press('Enter');

      // Allow time for the agent to perform the workflow.
      await window.waitForTimeout(45_000);

      // Capture the current session timeline output.
      let timelineText = '';
      try {
        timelineText = await window
          .locator('[data-testid="session-timeline"]')
          .evaluateAll(elements => elements.map(element => element.textContent ?? '').join('\n'));
      } catch (error) {
        consoleLogs.push(`[warn] Failed to capture session timeline: ${(error as Error).message}`);
      }

      // Capture screenshot of the session dialog state.
      const screenshot = await window.screenshot({ fullPage: true });
      await testInfo.attach('session-screenshot', {
        body: screenshot,
        contentType: 'image/png',
      });
      fs.writeFileSync(path.join(artifactsDir, 'session.png'), screenshot);

      if (!fs.existsSync(artifactsDir)) {
        fs.mkdirSync(artifactsDir, { recursive: true });
      }

      if (!fs.existsSync(artifactsDir)) {
        fs.mkdirSync(artifactsDir, { recursive: true });
      }

      const logAttachment = consoleLogs.join('\n');
      await testInfo.attach('console-logs', {
        body: logAttachment,
        contentType: 'text/plain',
      });
      fs.writeFileSync(path.join(artifactsDir, 'console.log'), logAttachment, 'utf8');

      const networkAttachment = networkLogs
        .map(entry => `${entry.status} ${entry.method} ${entry.url}`)
        .join('\n');
      await testInfo.attach('network-logs', {
        body: networkAttachment,
        contentType: 'text/plain',
      });
      fs.writeFileSync(path.join(artifactsDir, 'network.log'), networkAttachment, 'utf8');

      const electronStdout = mainLogs.stdout.join('');
      const electronStderr = mainLogs.stderr.join('');
      await testInfo.attach('electron-main-stdout', {
        body: electronStdout,
        contentType: 'text/plain',
      });
      await testInfo.attach('electron-main-stderr', {
        body: electronStderr,
        contentType: 'text/plain',
      });
      fs.writeFileSync(path.join(artifactsDir, 'main.stdout.log'), electronStdout, 'utf8');
      fs.writeFileSync(path.join(artifactsDir, 'main.stderr.log'), electronStderr, 'utf8');

      if (timelineText) {
        await testInfo.attach('session-timeline', {
          body: timelineText,
          contentType: 'text/plain',
        });
        fs.writeFileSync(path.join(artifactsDir, 'timeline.txt'), timelineText, 'utf8');
      }
    } finally {
      await electronApp.close();
    }

  });
});
