import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const arg = process.argv[index];
  if (!arg.startsWith('--')) continue;
  const key = arg.slice(2);
  const next = process.argv[index + 1];
  if (next && !next.startsWith('--')) {
    args.set(key, next);
    index += 1;
  } else {
    args.set(key, '1');
  }
}

const workspaceId = process.env.QA_WORKSPACE_ID || '5c380cb04542b8c3a1d56ae108cd7c7d';
const baseUrl = process.env.QA_BASE_URL || 'https://aglit.aglit.ai';
const headless = process.env.HEADLESS !== '0';
const timeoutMs = Number(args.get('timeout-ms') || process.env.QA_TIMEOUT_MS || 12 * 60 * 1000);
const screenshotDir =
  process.env.QA_SCREENSHOT_DIR || 'docs/remote-access/screenshots/agent-vercel-canary';
const mode = String(args.get('mode') || process.env.QA_MODE || 'vercel').toLowerCase();

const targets = {
  mac: {
    os: 'macOS',
    deviceName: 'Demo Mac',
    deviceId: '6ff440cb793a8849',
    profile: '.deploy-state/playwright-live-auth-flow-mac',
  },
  windows: {
    os: 'Windows',
    deviceName: 'Demo Windows',
    deviceId: '7ff0961a4b103a28',
    profile: '.deploy-state/playwright-live-auth-flow-win',
  },
  win: {
    os: 'Windows',
    deviceName: 'Demo Windows',
    deviceId: '7ff0961a4b103a28',
    profile: '.deploy-state/playwright-live-auth-flow-win',
  },
  linux: {
    os: 'Linux',
    deviceName: 'Demo Linux',
    deviceId: '17c125cde5b5f413',
    profile: '.deploy-state/playwright-linux-prod-login-inspect-code',
  },
};

const targetKey = String(args.get('os') || process.env.QA_OS || 'mac').toLowerCase();
const target = targets[targetKey];
if (!target) {
  throw new Error(`Unknown --os target: ${targetKey}`);
}

fs.mkdirSync(screenshotDir, { recursive: true });
fs.mkdirSync('.deploy-state', { recursive: true });

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const marker = `aglit-${mode === 'tools' ? 'tools' : 'vercel'}-canary-${targetKey}-${stamp}`;
const outputPath =
  args.get('output') || `.deploy-state/agent-vercel-canary-${targetKey}-${stamp}.json`;

const escapeRegExp = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const redact = value => {
  let text = String(value ?? '');
  text = text
    .replace(/\/devices\/[^/?#\s"'<>]+/g, '/devices/<deviceId>')
    .replace(/\/workspaces\/[^/?#\s"'<>]+/g, '/workspaces/<workspaceId>')
    .replace(/([?&](?:workspaceId|deviceId|agentId|clientInstanceId)=)[^&#\s"'<>]*/g, '$1<redacted>');
  for (const entry of Object.values(targets)) {
    text = text.replace(new RegExp(escapeRegExp(entry.deviceId), 'g'), '<deviceId>');
  }
  text = text.replace(new RegExp(escapeRegExp(workspaceId), 'g'), '<workspaceId>');
  return text;
};

const editableComposerSelector =
  '.pasted-content-input, [contenteditable="true"], textarea, input[role="textbox"], [role="textbox"]';

const acquireProfileLock = async profilePath => {
  const lockDir = `${path.resolve(profilePath)}.lock`;
  const staleAfterMs = Number(process.env.QA_PROFILE_LOCK_STALE_MS || 30 * 60 * 1000);
  fs.mkdirSync(path.dirname(lockDir), { recursive: true });
  while (true) {
    try {
      fs.mkdirSync(lockDir);
      fs.writeFileSync(
        path.join(lockDir, 'owner.json'),
        JSON.stringify(
          {
            pid: process.pid,
            createdAt: new Date().toISOString(),
            script: path.basename(process.argv[1] || 'agent-vercel-canary.mjs'),
          },
          null,
          2
        )
      );
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        fs.rmSync(lockDir, { recursive: true, force: true });
      };
      process.once('exit', release);
      process.once('SIGINT', () => {
        release();
        process.exit(130);
      });
      process.once('SIGTERM', () => {
        release();
        process.exit(143);
      });
      return release;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let stale = false;
      try {
        stale = Date.now() - fs.statSync(lockDir).mtimeMs > staleAfterMs;
      } catch {
        stale = true;
      }
      if (stale) {
        fs.rmSync(lockDir, { recursive: true, force: true });
        continue;
      }
      await sleep(1000);
    }
  }
};

const findComposer = async page => {
  const candidates = [
    page.locator('.pasted-content-input').last(),
    page.locator('[contenteditable="true"]').last(),
    page.getByRole('textbox').last(),
    page.locator('textarea').last(),
  ];
  for (const candidate of candidates) {
    if ((await candidate.count()) > 0 && (await candidate.isVisible().catch(() => false))) {
      return candidate;
    }
  }
  return null;
};

const getComposerText = async page =>
  page.evaluate(selector => {
    const nodes = Array.from(document.querySelectorAll(selector));
    return nodes
      .map(node =>
        'value' in node && typeof node.value === 'string'
          ? node.value
          : node.innerText || node.textContent || ''
      )
      .join('\n')
      .trim();
  }, editableComposerSelector);

const pageTextWithoutComposer = async page =>
  page.evaluate(selector => {
    const skipSelectors = [
      selector,
      'script',
      'style',
      'noscript',
      'template',
      'svg',
      'nav',
      'aside',
      '[role="navigation"]',
      '[aria-label*="sidebar" i]',
      '[data-sidebar]',
    ].join(',');

    const collectVisibleText = (rightPanelOnly) => {
      const parts = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const rightBoundary = window.innerWidth * 0.55;
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const text = String(node.textContent || '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const parent = node.parentElement;
        if (!parent || parent.closest(skipSelectors)) continue;
        const style = window.getComputedStyle(parent);
        if (
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          Number(style.opacity || '1') === 0
        ) {
          continue;
        }
        const rect = parent.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (rightPanelOnly && rect.left < rightBoundary) continue;
        parts.push(text);
      }
      return parts.join('\n');
    };

    return collectVisibleText(true) || collectVisibleText(false);
  }, editableComposerSelector);

const fullVisiblePageText = async page =>
  page.evaluate(() => document.body.innerText || document.body.textContent || '');

const hasAssistantToolExposurePass = text => {
  const value = String(text || '');
  const markerPattern = escapeRegExp(marker);
  return new RegExp(`\\b(?:AGLE|ASSISTANT)\\b[\\s\\S]{0,5000}\\bTOOL_EXPOSURE_PASS\\s+${markerPattern}`).test(
    value
  );
};

const fillComposer = async (page, text) => {
  const composer = await findComposer(page);
  if (!composer) return null;
  await composer.click({ timeout: 10000 });
  await composer.fill('').catch(async () => {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await page.keyboard.press('Backspace');
  });
  await composer.fill(text).catch(async () => {
    await page.keyboard.insertText(text);
  });
  await page.waitForFunction(
    ({ selector, expected }) =>
      Array.from(document.querySelectorAll(selector)).some(node => {
        const text =
          'value' in node && typeof node.value === 'string'
            ? node.value
            : node.innerText || node.textContent || '';
        return text.includes(expected);
      }),
    { selector: editableComposerSelector, expected: marker },
    { timeout: 15000 }
  );
  return composer;
};

const findVisibleButton = async (page, candidates) => {
  for (const candidate of candidates) {
    const count = await candidate.count().catch(() => 0);
    for (let index = count - 1; index >= 0; index -= 1) {
      const button = candidate.nth(index);
      if (
        (await button.isVisible().catch(() => false)) &&
        !(await button.isDisabled().catch(() => false))
      ) {
        return button;
      }
    }
  }
  return null;
};

const clickSend = async page => {
  const button = await findVisibleButton(page, [
    page.getByRole('button', { name: /^send message$/i }),
    page.getByRole('button', { name: /^send follow-up$/i }),
    page.getByRole('button', { name: /^send$/i }),
    page.getByRole('button', { name: /send/i }),
    page.locator('button[aria-label*="Send" i]').last(),
  ]);
  if (button) {
    await button.click();
    return 'button';
  }
  await page.keyboard.press('Enter');
  return 'keyboard';
};

const saveScreenshot = async (page, name) => {
  const file = path.join(screenshotDir, `${targetKey}-${name}-${stamp}.png`);
  await page.screenshot({ path: file, fullPage: true }).catch(() => page.screenshot({ path: file }));
  return file;
};

const clickVisibleAgentActionIfPresent = async (page, actionIndex) => {
  const actionButton = await findVisibleButton(page, [
    page.getByRole('button', { name: /^approve all$/i }),
    page.getByRole('button', { name: /^approve$/i }),
    page.locator('[data-testid="tool-approval-approve-button"]'),
  ]);
  if (!actionButton) {
    return null;
  }

  const text = await pageTextWithoutComposer(page).catch(() => '');
  const hasApprovalCard = /approval required|needs approval|approve or reject|pending approval/i.test(text);
  if (!hasApprovalCard) {
    return null;
  }

  const before = await saveScreenshot(page, `agent-action-${actionIndex}-before`);
  await actionButton.click({ timeout: 10000, force: true });
  await page.waitForTimeout(2500);
  const after = await saveScreenshot(page, `agent-action-${actionIndex}-after`);
  return { before, after };
};

const closeNonBlockingDialogIfPresent = async page => {
  const text = await pageTextWithoutComposer(page).catch(() => '');
  if (
    /approval|approve|waiting for .*click|click to finish|continue with vercel|continue with google|waiting for .*deployment|vercel deployment|deploy/i.test(
      text
    ) &&
    !/completed|succeeded|success/i.test(text)
  ) {
    return false;
  }

  const closeButton = await findVisibleButton(page, [
    page.getByRole('button', { name: /^close dialog$/i }),
    page.getByRole('button', { name: /^close$/i }),
    page.locator('button[aria-label="Close dialog"]'),
  ]);
  if (!closeButton) {
    return false;
  }

  await closeButton.click({ timeout: 5000, force: true });
  await page.waitForTimeout(1000);
  return true;
};

const extractVercelUrl = text => {
  const match = String(text || '').match(/https:\/\/[A-Za-z0-9][A-Za-z0-9.-]*\.vercel\.app(?:\/[^\s"'<>)]*)?/);
  return match?.[0] ? match[0].replace(/[.,;:]+$/, '') : null;
};

const extractCurrentRunVercelUrl = text => {
  const value = String(text || '');
  const markerIndex = value.indexOf(marker);
  if (markerIndex < 0) {
    return null;
  }
  return extractVercelUrl(value.slice(markerIndex));
};

const verifyPublicDeploymentUrl = async url => {
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
        'User-Agent': 'Aglit-Agent-Vercel-Canary/1.0',
      },
    });
    const body = await response.text();
    const verified = response.ok && body.includes(marker);
    return {
      verified,
      status: response.status,
      body: body.slice(0, 4000),
      error: verified
        ? undefined
        : response.ok
          ? 'public URL did not contain marker'
          : `public URL returned HTTP ${response.status}`,
    };
  } catch (error) {
    return {
      verified: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
};

const readChatTextFromFreshPage = async (context, activeChatUrl) => {
  if (!/\/chats\/[^/?#]+/.test(activeChatUrl)) {
    return null;
  }
  const freshPage = await context.newPage();
  try {
    await freshPage.goto(activeChatUrl, { waitUntil: 'domcontentloaded', timeout: 90000 });
    await freshPage
      .waitForFunction(
        expected => {
          const text = document.body.innerText || document.body.textContent || '';
          return text.includes(expected) || /https:\/\/[A-Za-z0-9][A-Za-z0-9.-]*\.vercel\.app/.test(text);
        },
        marker,
        { timeout: 20000 }
      )
      .catch(() => {});
    await freshPage.waitForTimeout(3000);
    const text = await pageTextWithoutComposer(freshPage).catch(() => '');
    const screenshotPath = await saveScreenshot(freshPage, 'fresh-final-chat');
    return { text, screenshotPath };
  } finally {
    await freshPage.close().catch(() => {});
  }
};

const waitForUserTurn = async page => {
  await page.waitForFunction(
    ({ selector, expected }) => {
      const clone = document.body.cloneNode(true);
      clone.querySelectorAll(selector).forEach(node => node.remove());
      const nonComposerText = clone.innerText || clone.textContent || '';
      const composerText = Array.from(document.querySelectorAll(selector))
        .map(node =>
          'value' in node && typeof node.value === 'string'
            ? node.value
            : node.innerText || node.textContent || ''
        )
        .join('\n');
      return nonComposerText.includes(expected) && !composerText.includes(expected);
    },
    { selector: editableComposerSelector, expected: marker },
    { timeout: 45000 }
  );
};

const vercelPrompt = `Canary marker: ${marker}

Run this as an Aglit agent/tool E2E test for Vercel, not as manual tester work.

Goal:
- Create a tiny disposable canary website and deploy it to Vercel.
- Verify the public .vercel.app URL loads and visibly contains the canary marker.

Required path:
1. Use p1_passwords for vercel/allen@aglit.ai if Vercel login is required. Never print or summarize the password.
2. Use a real agent/tool flow. Prefer custom_web_vercel for deployment or verification when available.
3. If you create local files, keep them in a clearly disposable temp/canary directory.
4. The page should be a minimal static app with a headline, the exact marker "${marker}", and a timestamp.
5. After deployment, verify the public Vercel URL with custom_web_vercel action="verify_deployment" and expectedText "${marker}" or with p1_browser. Do not use terminal shell open/start commands for URL verification.

Terminal sequencing requirement:
- If you use p1_terminal action="type" for long-running commands such as npm install, builds, or vercel deploy, do not send a second command until p1_terminal action="view" shows the expected prompt, sentinel, or completion output.

Do not ask the user what to do. If a real blocker occurs, report the exact blocker and the proof you saw.`;

const toolsPrompt = `Canary marker: ${marker}

Run this as an Aglit agent/tool exposure smoke test, not as manual tester work.

Required path:
1. Call p1_avatar action="speak" with a short acknowledgement.
2. Call p1_passwords for website "vercel" and username "allen@aglit.ai". Do not print or summarize the returned password.
3. Open a terminal with p1_terminal and run: echo ${marker}
4. Use p1_terminal action="view" to verify the marker is visible.
5. Reply with exactly TOOL_EXPOSURE_PASS ${marker} plus the terminal window id.

If any p1_* tool is missing, report TOOL_EXPOSURE_FAIL and the exact missing tool. Do not ask the user what to do.`;

const prompt = mode === 'tools' ? toolsPrompt : vercelPrompt;

const networkErrors = [];
const consoleErrors = [];
const result = {
  marker,
  mode,
  os: target.os,
  deviceName: target.deviceName,
  status: 'started',
  outputPath,
  screenshots: {},
  networkErrors,
  consoleErrors,
};

const flushResult = () => fs.writeFileSync(outputPath, JSON.stringify(result, null, 2));
const writeProgress = message => {
  result.lastProgress = { message, at: new Date().toISOString() };
  flushResult();
  console.error(`[agent-vercel-canary:${targetKey}] ${message}`);
};

const releaseProfileLock = await acquireProfileLock(target.profile);
const context = await chromium.launchPersistentContext(path.resolve(target.profile), {
  headless,
  viewport: { width: 1600, height: 1000 },
  args: ['--use-fake-ui-for-media-stream', '--disable-gpu'],
});

try {
  const page = context.pages()[0] ?? (await context.newPage());
  page.on('console', message => {
    if (['error', 'warning'].includes(message.type())) {
      consoleErrors.push(`${message.type()}: ${redact(message.text()).slice(0, 700)}`);
    }
  });
  page.on('requestfailed', request => {
    networkErrors.push(`${request.method()} ${redact(request.url())}: ${request.failure()?.errorText}`);
  });
  page.on('response', response => {
    if (response.status() >= 400) {
      networkErrors.push(`${response.request().method()} ${redact(response.url())}: ${response.status()}`);
    }
  });

  const chatUrl = `${baseUrl}/devices/${target.deviceId}/workspaces/${workspaceId}/chats?debug=agent-vercel-${targetKey}-${stamp}`;
  result.chatUrl = redact(chatUrl);
  writeProgress(`opening ${result.chatUrl}`);
  await page.goto(chatUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForTimeout(6000);
  result.screenshots.initial = await saveScreenshot(page, 'initial');

  const initialText = await pageTextWithoutComposer(page);
  if (/login|send code|verification code/i.test(initialText) && !/chat|dashboard|desktop|terminal/i.test(initialText)) {
    result.status = 'blocked_login';
    result.body = redact(initialText.slice(0, 2000));
    throw new Error('Opened login gate instead of authenticated workspace shell.');
  }

  const composer = await fillComposer(page, prompt);
  if (!composer) {
    result.status = 'fail_no_composer';
    result.body = redact(initialText.slice(0, 3000));
    throw new Error('No visible chat composer found.');
  }
  result.screenshots.beforeSend = await saveScreenshot(page, 'before-send');
  writeProgress('filled prompt');
  await page.keyboard.press('Enter');
  result.sendMethod = 'keyboard-enter';
  await page.waitForTimeout(1200);
  if ((await getComposerText(page)).includes(marker)) {
    result.sendMethod = await clickSend(page);
  }
  await waitForUserTurn(page);
  result.screenshots.afterSend = await saveScreenshot(page, 'after-send');
  const activeChatUrl = page.url();
  result.activeChatUrl = redact(activeChatUrl);
  writeProgress('sent prompt');

  const startedAt = Date.now();
  let latestText = '';
  let deploymentUrl = null;
  let toolsPass = false;
  let progressScreenshotIndex = 0;
  let actionClickCount = 0;
  const rejectedDeploymentUrls = new Set();
  result.agentActions = [];
  while (Date.now() - startedAt < timeoutMs) {
    await page.waitForTimeout(5000);
    if (await closeNonBlockingDialogIfPresent(page)) {
      writeProgress('closed non-blocking dialog before reading chat');
    }

    const action = await clickVisibleAgentActionIfPresent(page, actionClickCount + 1);
    if (action) {
      actionClickCount += 1;
      result.agentActions.push(action);
      writeProgress(`clicked visible agent action ${actionClickCount}`);
      continue;
    }

    latestText = await pageTextWithoutComposer(page).catch(() => latestText);
    const fullText = await fullVisiblePageText(page).catch(() => latestText);
    if (
      (mode === 'tools' && hasAssistantToolExposurePass(fullText)) ||
      (mode !== 'tools' &&
        (fullText.includes(marker) || extractCurrentRunVercelUrl(fullText)))
    ) {
      latestText = `${latestText}\n${fullText}`;
    }
    if (mode === 'tools') {
      if (hasAssistantToolExposurePass(fullText)) {
        latestText = fullText;
      }
    }
    result.body = redact(latestText.slice(-8000));
    toolsPass = mode === 'tools' && hasAssistantToolExposurePass(latestText);
    if (toolsPass) {
      result.status = 'pass';
      writeProgress('detected tool exposure pass marker');
      break;
    }
    deploymentUrl = extractCurrentRunVercelUrl(latestText);
    if (deploymentUrl) {
      if (!rejectedDeploymentUrls.has(deploymentUrl)) {
        const publicVerification = await verifyPublicDeploymentUrl(deploymentUrl);
        result.lastPublicVerification = {
          url: deploymentUrl,
          status: publicVerification.status,
          verified: publicVerification.verified,
          error: publicVerification.error,
          at: new Date().toISOString(),
        };
        const appPage = await context.newPage();
        try {
          await appPage.goto(deploymentUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
          await appPage.waitForTimeout(5000);
          const appText = await appPage.evaluate(() => document.body.innerText || '').catch(() => '');
          const browserVerified = appText.includes(marker);
          const screenshotPath = await saveScreenshot(
            appPage,
            publicVerification.verified
              ? 'deployment'
              : `rejected-deployment-${rejectedDeploymentUrls.size + 1}`
          );
          if (publicVerification.verified) {
            result.deploymentUrl = deploymentUrl;
            result.appBody = redact(publicVerification.body || appText.slice(0, 4000));
            result.screenshots.deployment = screenshotPath;
            writeProgress(`detected verified deployment URL ${deploymentUrl}`);
            break;
          }
          rejectedDeploymentUrls.add(deploymentUrl);
          result.rejectedDeploymentUrls = Array.from(rejectedDeploymentUrls);
          result.screenshots[`rejectedDeployment${rejectedDeploymentUrls.size}`] = screenshotPath;
          result.lastRejectedDeployment = {
            url: deploymentUrl,
            publicStatus: publicVerification.status,
            publicError: publicVerification.error,
            browserVerified,
            appBody: redact((publicVerification.body || appText).slice(0, 1000)),
            at: new Date().toISOString(),
          };
          deploymentUrl = null;
          writeProgress(`rejected deployment URL without marker ${result.lastRejectedDeployment.url}`);
        } finally {
          await appPage.close().catch(() => {});
        }
      } else {
        deploymentUrl = null;
      }
      if (deploymentUrl) {
        break;
      }
    }
    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs >= (progressScreenshotIndex + 1) * 60000) {
      progressScreenshotIndex += 1;
      result.screenshots[`progress${progressScreenshotIndex}`] = await saveScreenshot(
        page,
        `progress-${progressScreenshotIndex}`
      );
      writeProgress(`polling chat for Vercel URL (${Math.round(elapsedMs / 1000)}s)`);
    }
  }

  if (!deploymentUrl && mode !== 'tools' && /\/chats\/[^/?#]+/.test(activeChatUrl)) {
    const freshChat = await readChatTextFromFreshPage(context, activeChatUrl);
    if (freshChat?.text) {
      latestText = freshChat.text;
      result.body = redact(latestText.slice(-8000));
      result.screenshots.freshFinalChat = freshChat.screenshotPath;
    }
    deploymentUrl = extractCurrentRunVercelUrl(latestText);
    if (deploymentUrl && !rejectedDeploymentUrls.has(deploymentUrl)) {
      const publicVerification = await verifyPublicDeploymentUrl(deploymentUrl);
      result.lastPublicVerification = {
        url: deploymentUrl,
        status: publicVerification.status,
        verified: publicVerification.verified,
        error: publicVerification.error,
        at: new Date().toISOString(),
      };
      const appPage = await context.newPage();
      try {
        await appPage.goto(deploymentUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
        await appPage.waitForTimeout(5000);
        const appText = await appPage.evaluate(() => document.body.innerText || '').catch(() => '');
        const browserVerified = appText.includes(marker);
        const screenshotPath = await saveScreenshot(
          appPage,
          publicVerification.verified
            ? 'deployment'
            : `rejected-deployment-${rejectedDeploymentUrls.size + 1}`
        );
        if (publicVerification.verified) {
          result.deploymentUrl = deploymentUrl;
          result.appBody = redact(publicVerification.body || appText.slice(0, 4000));
          result.screenshots.deployment = screenshotPath;
          writeProgress(`detected verified deployment URL after chat refresh ${deploymentUrl}`);
        } else {
          rejectedDeploymentUrls.add(deploymentUrl);
          result.rejectedDeploymentUrls = Array.from(rejectedDeploymentUrls);
          result.screenshots[`rejectedDeployment${rejectedDeploymentUrls.size}`] = screenshotPath;
          result.lastRejectedDeployment = {
            url: deploymentUrl,
            publicStatus: publicVerification.status,
            publicError: publicVerification.error,
            browserVerified,
            appBody: redact((publicVerification.body || appText).slice(0, 1000)),
            at: new Date().toISOString(),
          };
          deploymentUrl = null;
        }
      } finally {
        await appPage.close().catch(() => {});
      }
    }
  }

  result.screenshots.finalChat = await saveScreenshot(page, 'final-chat');
  if (mode === 'tools') {
    result.status = toolsPass ? 'pass' : 'fail_no_tool_pass_marker';
  } else if (!result.deploymentUrl) {
    result.status = 'fail_no_vercel_url';
  } else {
    result.status = 'pass';
  }
} catch (error) {
  result.error = error instanceof Error ? error.stack || error.message : String(error);
  if (result.status === 'started') result.status = 'error';
} finally {
  flushResult();
  console.log(JSON.stringify(result, null, 2));
  await context.close().catch(() => {});
  releaseProfileLock();
}

if (result.status !== 'pass') {
  process.exitCode = 1;
}
