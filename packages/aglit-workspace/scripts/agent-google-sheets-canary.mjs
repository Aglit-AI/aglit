import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const arg = process.argv[index];
  if (!arg.startsWith('--')) {
    continue;
  }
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
const agentId = process.env.QA_AGENT_ID || 'aglit-agle-agent';
const baseUrl = process.env.QA_BASE_URL || 'https://aglit.aglit.ai';
const headless = process.env.HEADLESS !== '0';
const screenshotDir =
  process.env.QA_SCREENSHOT_DIR || 'docs/remote-access/screenshots/agent-sheets-canary';
const timeoutMs = Number(args.get('timeout-ms') || process.env.QA_TIMEOUT_MS || 8 * 60 * 1000);
const maxApprovalActions = Number(
  args.get('max-approvals') || process.env.QA_MAX_APPROVALS || 8
);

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
            script: path.basename(process.argv[1] || 'agent-google-sheets-canary.mjs'),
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
      if (error?.code !== 'EEXIST') {
        throw error;
      }
      let stale = false;
      try {
        const stat = fs.statSync(lockDir);
        stale = Date.now() - stat.mtimeMs > staleAfterMs;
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

const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const marker = `aglit-agent-sheets-${targetKey}-${stamp}`;
const outputPath =
  args.get('output') || `.deploy-state/agent-google-sheets-canary-${targetKey}-${stamp}.json`;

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
    const visibleNodes = nodes.filter(node => {
      const element = node;
      const rect = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    });
    return visibleNodes
      .map(node => {
        if ('value' in node && typeof node.value === 'string') {
          return node.value;
        }
        return node.innerText || node.textContent || '';
      })
      .join('\n')
      .trim();
  }, editableComposerSelector);

const pageTextWithoutComposer = async page =>
  page.evaluate(selector => {
    const clone = document.body.cloneNode(true);
    clone.querySelectorAll(selector).forEach(node => node.remove());
    return clone.innerText || clone.textContent || '';
  }, editableComposerSelector);

const normalizeSpreadsheetUrl = value => {
  const text = String(value || '').trim();
  const match = text.match(/https:\/\/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]+)/);
  return match?.[1] ? `https://docs.google.com/spreadsheets/d/${match[1]}/edit` : null;
};

const extractSpreadsheetUrl = async (page, fallbackText = '') => {
  const anchorUrl = await page
    .evaluate(() => {
      const links = Array.from(
        document.querySelectorAll('a[href*="docs.google.com/spreadsheets/d/"]')
      );
      for (const link of links) {
        const href = typeof link.href === 'string' ? link.href.trim() : '';
        if (href.includes('docs.google.com/spreadsheets/d/')) {
          const rect = link.getBoundingClientRect();
          const centerX = rect.left + rect.width / 2;
          const inSidebar =
            centerX > 0 &&
            centerX < Math.min(360, Math.max(280, window.innerWidth * 0.28));
          if (inSidebar) {
            continue;
          }
          return href;
        }
      }
      return null;
    })
    .catch(() => null);
  if (anchorUrl) {
    return normalizeSpreadsheetUrl(anchorUrl);
  }

  const bodyText =
    typeof fallbackText === 'string' && fallbackText.trim().length > 0
      ? fallbackText
      : await pageTextWithoutComposer(page).catch(() => '');
  const textUrl = normalizeSpreadsheetUrl(bodyText);
  if (textUrl) {
    return textUrl;
  }

  return null;
};

const fillComposer = async (page, text) => {
  const composer = await findComposer(page);
  if (!composer) {
    return null;
  }
  await composer.click({ timeout: 10000 });
  await composer.fill('').catch(async () => {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await page.keyboard.press('Backspace');
  });
  await composer.fill(text).catch(async () => {
    await composer.click({ timeout: 10000 });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText(text);
  });
  await page.waitForFunction(
    ({ selector, expected }) => {
      const nodes = Array.from(document.querySelectorAll(selector));
      return nodes.some(node => {
        const text =
          'value' in node && typeof node.value === 'string'
            ? node.value
            : node.innerText || node.textContent || '';
        return text.includes(expected);
      });
    },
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
  const candidates = [
    page.getByRole('button', { name: /^send message$/i }),
    page.getByRole('button', { name: /^send follow-up$/i }),
    page.getByRole('button', { name: /^send$/i }),
    page.getByRole('button', { name: /send/i }),
    page.locator('button[aria-label*="Send" i]').last(),
    page.locator('[data-testid*="send" i]').last(),
  ];
  const visibleButton = await findVisibleButton(page, candidates);
  if (visibleButton) {
    await visibleButton.click();
    return 'button';
  }
  await page.keyboard.press('Enter');
  return 'keyboard';
};

const pageText = async page => page.evaluate(() => document.body.innerText || '');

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
      const hasScopedChatSession = /\/chats\/[^/?#]+/.test(window.location.pathname);
      return (
        nonComposerText.includes(expected) &&
        (/\bYOU\b/i.test(nonComposerText) ||
          /HANDY|THINKING/i.test(nonComposerText) ||
          (hasScopedChatSession && !composerText.includes(expected)))
      );
    },
    { selector: editableComposerSelector, expected: marker },
    { timeout: 45000 }
  );
};

const getSessionIdFromUrl = page => {
  const match = page.url().match(/\/chats\/([^/?#]+)/);
  return match ? decodeURIComponent(match[1]) : null;
};

const approveVisibleToolIfPresent = async (page, approvalIndex) => {
  const approvalButton = await findVisibleButton(page, [
    page.locator('[data-testid="tool-approval-approve-button"]'),
    page.getByRole('button', { name: /^approve all$/i }),
    page.getByRole('button', { name: /^approve$/i }),
  ]);
  if (!approvalButton) {
    return null;
  }

  const rejectVisible =
    (await page.locator('[data-testid="tool-approval-reject-button"]').count().catch(() => 0)) > 0 ||
    ((await page.getByRole('button', { name: /^reject$/i }).count().catch(() => 0)) > 0 &&
      (await page.getByRole('button', { name: /^reject$/i }).last().isVisible().catch(() => false)));
  const nonComposerText = await pageTextWithoutComposer(page);
  if (!rejectVisible && !/approval required|needs approval|approve or reject|pending approval/i.test(nonComposerText)) {
    return null;
  }

  const before = await saveScreenshot(page, `approval-${approvalIndex}-before`);
  const approvalResponsePromise = page
    .waitForResponse(
      response =>
        /\/tools\/approval\/[^/]+\/approve/.test(response.url()) &&
        response.request().method() === 'POST',
      { timeout: 8000 }
    )
    .catch(() => null);
  await approvalButton.click();
  const approvalResponse = await approvalResponsePromise;
  let fallback = null;
  if (approvalResponse && approvalResponse.status() >= 400) {
    fallback = await page.evaluate(
      async ({ originalUrl, sessionId, agentId }) => {
        const url = new URL(originalUrl, window.location.origin);
        if (agentId) {
          url.searchParams.set('agentId', agentId);
        }
        const response = await fetch(`${url.pathname}${url.search}${url.hash}`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          credentials: 'include',
          body: JSON.stringify({
            ...(sessionId ? { targetSessionId: sessionId, sessionId } : {}),
            reason: 'Canary harness approval fallback with explicit agent scope',
          }),
        });
        return {
          status: response.status,
          ok: response.ok,
          body: await response.text().catch(() => ''),
        };
      },
      {
        originalUrl: approvalResponse.url(),
        sessionId: getSessionIdFromUrl(page),
        agentId,
      }
    );
  }
  await page.waitForTimeout(2500);
  const after = await saveScreenshot(page, `approval-${approvalIndex}-after`);
  return {
    before,
    after,
    ...(approvalResponse
      ? { uiApprovalStatus: approvalResponse.status(), uiApprovalUrl: redact(approvalResponse.url()) }
      : {}),
    ...(fallback ? { fallbackApproval: fallback } : {}),
  };
};

const saveScreenshot = async (page, name) => {
  const file = path.join(screenshotDir, `${targetKey}-${name}-${stamp}.png`);
  await page.screenshot({ path: file, fullPage: true }).catch(() => page.screenshot({ path: file }));
  return file;
};

const prompt = `Canary marker: ${marker}

Run this as an Aglit agent/tool test, not as manual browser work by the tester.

First action:
- Call custom_web_google_sheets to create and populate the spreadsheet.
- Do not inspect source files, use terminal, search the filesystem, or debug implementation code.
- Only use p1_browser/p1_desktop/CUA if the Google Sheets tool reports OAuth/login/consent recovery is required.

Acceptance criteria:
1. Verify Google OAuth readiness for allen@aglit.ai for Google Sheets and Drive scopes only. If OAuth is missing, run the Aglit Account Login/OAuth setup path and complete the visible Google login/consent flow using your CUA/browser tools before retrying the Google Sheets tool. Do not run Docs or Gmail OAuth checks in this spreadsheet canary; those are separate PRD cases.
2. Use your Aglit Google Sheets/custom_web_google_sheets tool to create a new Google Sheet titled "Aglit Agent Sheets Canary ${target.os} ${stamp}".
3. Populate the sheet with a visible table containing columns: Check, Status, Notes, Evidence.
4. Include rows for marker, OAuth readiness, formula coverage, formatting coverage, chart-or-summary coverage, and final status.
5. Add a formula cell that counts Pass rows and add a chart or summary table if the tool supports it.
6. Return the spreadsheet URL, spreadsheet ID if available, and screenshot/proof of the opened populated sheet.

Hard constraints:
- Do not use p1_terminal, shell commands, filesystem search, or source-code inspection in this canary.
- Do not create or populate the sheet through manual CUA, p1_desktop, Apple Numbers, visible-browser typing, or ad hoc spreadsheet UI automation.
- Do not open Google Sheets manually as the execution path. Use browser proof only after the Aglit Google Sheets/custom_web_google_sheets tool has created/populated the sheet.
- Manual CUA/browser control is allowed only for OAuth login and consent recovery. When the login page asks for credentials, call p1_passwords for google/allen@aglit.ai and enter the returned password only into the Google login form; do not print, log, copy, or summarize raw passwords.
- During Google OAuth recovery, continue through expected consent screens: click Advanced and "Go to Aglit AI (unsafe)" on the unverified-app screen, click Continue on "You're signing back in to Aglit AI", and select requested permission checkboxes if Google shows them before clicking Continue.
- If Google reports that the browser or app may not be secure, retry the login with the visible desktop/browser CUA path in the same session before declaring OAuth blocked.
- If custom_web_google_sheets is unavailable to the current assistant, stop and report the exact unavailable-tool or tool-scope issue.
- If Google OAuth is still missing or under-scoped after the login/consent recovery attempt, stop and report the exact missing account/scope/readiness issue.

Do not ask the user what to do. If an Aglit tool approval card is required, show it and wait for approval instead of bypassing it.`;

const networkErrors = [];
const consoleErrors = [];
const result = {
  marker,
  os: target.os,
  deviceName: target.deviceName,
  agentId,
  status: 'started',
  outputPath,
  screenshots: {},
  networkErrors,
  consoleErrors,
};

const flushResult = () => {
  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2));
};

const writeProgress = message => {
  result.lastProgress = {
    message,
    at: new Date().toISOString(),
  };
  flushResult();
  console.error(`[agent-google-sheets-canary:${targetKey}] ${message}`);
};

const profilePath = path.resolve(target.profile);
const releaseProfileLock = await acquireProfileLock(profilePath);
const context = await chromium.launchPersistentContext(profilePath, {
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

  const chatUrl = `${baseUrl}/devices/${target.deviceId}/workspaces/${workspaceId}/chats?debug=agent-sheets-${targetKey}-${stamp}`;
  result.chatUrl = redact(chatUrl);
  writeProgress(`opening ${result.chatUrl}`);
  await page.goto(chatUrl, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForTimeout(6000);
  result.screenshots.initial = await saveScreenshot(page, 'initial');
  writeProgress('opened scoped chat route');

  const initialText = await pageTextWithoutComposer(page);
  if (/login|send code|verification code/i.test(initialText) && !/chat|dashboard|desktop|terminal/i.test(initialText)) {
    result.status = 'blocked_login';
    result.body = redact(initialText.slice(0, 2000));
    process.exitCode = 2;
    throw new Error('Opened login gate instead of authenticated workspace shell.');
  }

  const composer = await fillComposer(page, prompt);
  if (!composer) {
    result.status = 'fail_no_composer';
    result.body = redact(initialText.slice(0, 3000));
    process.exitCode = 2;
    throw new Error('No visible chat composer found.');
  }

  result.composerTextBeforeSend = redact((await getComposerText(page)).slice(-2000));
  result.screenshots.beforeSend = await saveScreenshot(page, 'before-send');
  writeProgress('filled prompt');
  await page.keyboard.press('Enter');
  result.sendMethod = 'keyboard-enter';
  await page.waitForTimeout(1200);
  const composerTextAfterEnter = await getComposerText(page);
  if (composerTextAfterEnter.includes(marker)) {
    result.sendMethod = await clickSend(page);
  }
  await waitForUserTurn(page);
  result.sessionId = getSessionIdFromUrl(page);
  result.composerTextAfterSend = redact((await getComposerText(page)).slice(-2000));
  result.screenshots.afterSend = await saveScreenshot(page, 'after-send');
  writeProgress(`sent prompt session=${result.sessionId || 'unknown'}`);

  const startedAt = Date.now();
  let latestText = '';
  let sheetUrl = null;
  let sheetDetectedAt = 0;
  let approvalCount = 0;
  let progressScreenshotIndex = 0;
  result.approvals = [];
  while (Date.now() - startedAt < timeoutMs) {
    if (page.isClosed()) {
      result.pageClosed = true;
      break;
    }
    await page.waitForTimeout(5000).catch(() => {});
    if (page.isClosed()) {
      result.pageClosed = true;
      break;
    }
    const approval = await approveVisibleToolIfPresent(page, approvalCount + 1);
    if (approval) {
      approvalCount += 1;
      result.approvalVisible = true;
      result.approvals.push(approval);
      writeProgress(`approved visible tool card ${approvalCount}`);
      if (approvalCount >= maxApprovalActions) {
        result.approvalLimitReached = true;
        break;
      }
      continue;
    }

    latestText = await pageTextWithoutComposer(page);
    result.body = redact(latestText.slice(-7000));
    const detectedSheetUrl = await extractSpreadsheetUrl(page, latestText);
    if (detectedSheetUrl) {
      sheetUrl = detectedSheetUrl;
      result.sheetUrl = sheetUrl;
      if (!sheetDetectedAt) {
        sheetDetectedAt = Date.now();
      }
      writeProgress('detected spreadsheet URL in chat');
    }
    const elapsedMs = Date.now() - startedAt;
    if (elapsedMs >= (progressScreenshotIndex + 1) * 60000) {
      progressScreenshotIndex += 1;
      result.screenshots[`progress${progressScreenshotIndex}`] = await saveScreenshot(
        page,
        `progress-${progressScreenshotIndex}`
      );
      writeProgress(`polling chat for sheet URL (${Math.round(elapsedMs / 1000)}s)`);
    }
    const stillThinking = /\bTHINKING\b|Waiting for .*finish|Wait 60 secs|Wait 120 secs/i.test(
      latestText
    );
    if (sheetUrl && !stillThinking) {
      break;
    }
    if (sheetUrl && sheetDetectedAt && Date.now() - sheetDetectedAt >= 120_000) {
      break;
    }
  }

  if (!latestText && !page.isClosed()) {
    latestText = await pageTextWithoutComposer(page).catch(() => '');
  }
  if (!sheetUrl && !page.isClosed()) {
    const persistedText = await pageTextWithoutComposer(page).catch(() => '');
    sheetUrl = await extractSpreadsheetUrl(page, persistedText);
    if (!sheetUrl) {
      writeProgress('reloading chat route to verify persisted final response');
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 120000 }).catch(() => {});
      await page.waitForTimeout(7000).catch(() => {});
      result.screenshots.afterReload = await saveScreenshot(page, 'after-reload');
      latestText = await pageTextWithoutComposer(page).catch(() => latestText);
      sheetUrl = await extractSpreadsheetUrl(page, latestText);
    }
  }
  result.body = redact(latestText.slice(-7000));
  result.sheetUrl = sheetUrl;
  if (!page.isClosed()) {
    result.screenshots.final = await saveScreenshot(page, 'final');
  }
  if (sheetUrl) {
    result.status = 'sheet_url_found';
    const sheetPage = await context.newPage();
    await sheetPage.goto(sheetUrl, { waitUntil: 'domcontentloaded', timeout: 120000 }).catch(error => {
      result.sheetOpenError = String(error);
    });
    await sheetPage.waitForTimeout(7000).catch(() => {});
    result.sheetBody = redact((await pageText(sheetPage).catch(() => '')).slice(0, 5000));
    result.screenshots.sheet = await saveScreenshot(sheetPage, 'sheet-opened');
    const sheetHasMarker = result.sheetBody.includes(marker);
    const sheetHasFormulaEvidence = /COUNTIF|formula|Pass rows|summary/i.test(result.sheetBody);
    result.status = sheetHasMarker && sheetHasFormulaEvidence ? 'pass' : 'partial_sheet_opened';
  } else if (result.approvalLimitReached) {
    result.status = 'blocked_approval_limit';
  } else if (result.approvalVisible) {
    result.status = 'blocked_approval_visible';
  } else if (result.pageClosed) {
    result.status = 'error_page_closed';
  } else if (/I.m ready|What would you like me to work on/i.test(result.body)) {
    result.status = 'fail_prompt_not_executed';
  } else {
    result.status = 'fail_no_sheet_url';
  }
} catch (error) {
  result.error = error instanceof Error ? error.stack || error.message : String(error);
  if (result.status === 'started') {
    result.status = 'error';
  }
} finally {
  flushResult();
  console.log(JSON.stringify(result, null, 2));
  await context.close().catch(() => {});
  releaseProfileLock();
}

if (!['pass', 'blocked_approval_visible'].includes(result.status)) {
  process.exitCode = 1;
}
