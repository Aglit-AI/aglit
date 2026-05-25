import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const baseUrl = process.env.QA_BASE_URL || 'https://aglit.aglit.ai';
const workspaceId = process.env.QA_WORKSPACE_ID || '5c380cb04542b8c3a1d56ae108cd7c7d';
const deviceId = process.env.QA_DEVICE_ID;
const command = process.env.QA_COMMAND;
const managedDeviceProfiles = new Map([
  ['6ff440cb793a8849', '.deploy-state/playwright-live-auth-flow-mac'],
  ['7ff0961a4b103a28', '.deploy-state/playwright-live-auth-flow-win'],
  ['17c125cde5b5f413', '.deploy-state/playwright-linux-prod-login-inspect-code'],
]);
const managedDevicePlatforms = new Map([
  ['6ff440cb793a8849', 'posix'],
  ['7ff0961a4b103a28', 'windows'],
  ['17c125cde5b5f413', 'posix'],
]);
const profileDir = path.resolve(
  process.env.QA_PROFILE ||
    managedDeviceProfiles.get(deviceId || '') ||
    `.deploy-state/playwright-terminal-${deviceId || 'device'}`
);
const screenshotPath = path.resolve(
  process.env.QA_SCREENSHOT || `.deploy-state/terminal-${deviceId || 'device'}-${Date.now()}.png`
);
const outputPath = process.env.QA_OUTPUT_JSON
  ? path.resolve(process.env.QA_OUTPUT_JSON)
  : null;
const headless = process.env.HEADLESS !== '0';
const timeoutMs = Number.parseInt(process.env.QA_TIMEOUT_MS || '120000', 10);

if (!deviceId || !deviceId.trim()) {
  throw new Error('QA_DEVICE_ID is required');
}
if (!command || !command.trim()) {
  throw new Error('QA_COMMAND is required');
}

fs.mkdirSync(profileDir, { recursive: true });
fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
if (outputPath) {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
}

const commandBase64 = Buffer.from(command, 'utf8').toString('base64');
const marker = `__AGLIT_TERMINAL_DONE_${Date.now()}__`;
const platform =
  process.env.QA_TERMINAL_PLATFORM?.trim().toLowerCase() ||
  managedDevicePlatforms.get(deviceId || '') ||
  'posix';
const wrappedCommand =
  platform === 'windows'
    ? (() => {
        const psScript = `$ErrorActionPreference = 'Continue'\nWrite-Output '__AGLIT_TERMINAL_START__'\n$cmd = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${commandBase64}'))\ntry {\n  Invoke-Expression $cmd\n  $code = if ($LASTEXITCODE -is [int]) { $LASTEXITCODE } else { 0 }\n} catch {\n  Write-Error $_\n  $code = 1\n}\nWrite-Output '${marker}:'$code\n`;
        const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
        return `powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encoded}`;
      })()
    : `python3 -c "import base64, subprocess; cmd=base64.b64decode('${commandBase64}').decode('utf-8'); print('__AGLIT_TERMINAL_START__', flush=True); proc=subprocess.run(['/bin/bash','-lc',cmd], text=True); print('${marker}:%s' % proc.returncode, flush=True)"`;

const context = await chromium.launchPersistentContext(profileDir, {
  headless,
  viewport: { width: 1600, height: 1000 },
  args: ['--use-fake-ui-for-media-stream'],
});
const page = context.pages()[0] ?? (await context.newPage());
const networkErrors = [];
const consoleErrors = [];

page.on('requestfailed', request => {
  const url = request.url();
  if (url.includes('/remote-access/') || url.includes(`${deviceId}-api.aglit.ai`)) {
    networkErrors.push({
      method: request.method(),
      url,
      error: request.failure()?.errorText ?? 'request failed',
    });
  }
});
page.on('response', async response => {
  const url = response.url();
  if (response.status() >= 400 && (url.includes('/remote-access/') || url.includes('/api/'))) {
    let body = '';
    try {
      body = (await response.text()).slice(0, 1000);
    } catch {
      body = '';
    }
    networkErrors.push({
      method: response.request().method(),
      url,
      status: response.status(),
      body,
    });
  }
});
page.on('console', message => {
  if (message.type() === 'error' || message.type() === 'warning') {
    consoleErrors.push({
      type: message.type(),
      text: message.text().slice(0, 1000),
    });
  }
});

const terminalUrl = `${baseUrl}/devices/${encodeURIComponent(deviceId)}/workspaces/${encodeURIComponent(
  workspaceId
)}/terminal?commandProbe=${Date.now()}`;

try {
  await page.goto(terminalUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
  await page.waitForTimeout(8000);

  for (const selector of [
    '.xterm-helper-textarea',
    '.xterm textarea',
    '.xterm',
    '[role="application"]',
    'textarea',
  ]) {
    const target = page.locator(selector).first();
    if ((await target.count().catch(() => 0)) > 0 && (await target.isVisible().catch(() => false))) {
      await target.click({ timeout: 10000, force: true }).catch(() => {});
      break;
    }
  }
  await page
    .locator('.xterm')
    .first()
    .evaluate(element => {
      const textarea = element.querySelector('textarea');
      if (textarea instanceof HTMLTextAreaElement) {
        textarea.focus();
      }
    })
    .catch(() => {});
  const box = await page.locator('.xterm, [role="application"]').first().boundingBox().catch(() => null);
  if (box) {
    await page.mouse.click(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2));
  }

  await page.keyboard.insertText(wrappedCommand);
  await page.keyboard.press('Enter');
  await page
    .getByRole('button', { name: /^run$/i })
    .click({ timeout: 3000 })
    .catch(() => {});
  await page.waitForFunction(doneMarker => document.body.innerText.includes(doneMarker), marker, {
    timeout: timeoutMs,
  });
} finally {
  await page.screenshot({ path: screenshotPath, fullPage: false }).catch(() => {});
}

const text = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '');
await context.close();

const result = {
  terminalUrl,
  command,
  marker,
  exitCode: (() => {
    const match = text.match(new RegExp(`${marker}:\\s*(\\d+)`));
    return match ? Number(match[1]) : null;
  })(),
  text,
  networkErrors,
  consoleErrors,
  screenshotPath,
};

if (outputPath) {
  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2));
}
console.log(JSON.stringify(result, null, 2));
