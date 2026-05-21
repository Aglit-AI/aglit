#!/usr/bin/env node

/**
 * Google Play Console review-state automation via the Aglit browser tool.
 *
 * Android Publisher API can upload and commit edits, but some account states require
 * the final "send for review" action in Play Console. This helper uses p1_browser
 * through the local Aglit SDK/browser runtime instead of embedding a separate
 * browser automation stack.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const DEFAULT_DEVELOPER_ID = '6130251203413683381';
const DEFAULT_CONSOLE_APP_ID = '4974019664912457771';
const DEFAULT_TIMEOUT_MS = 120_000;
const POLL_INTERVAL_MS = 2_000;

function loadEnvFile(envPath, options = {}) {
  const { override = false } = options;
  if (!fs.existsSync(envPath)) return;
  const envContent = fs.readFileSync(envPath, 'utf8');
  envContent.split(/\r?\n/).forEach(line => {
    const trimmedLine = line.trim();
    if (!trimmedLine || trimmedLine.startsWith('#')) return;
    const match = trimmedLine.match(/^([^=:#]+)=(.*)$/);
    if (!match) return;
    const key = match[1].trim();
    const value = match[2].trim();
    if (override || !process.env[key]) {
      process.env[key] = value;
    }
  });
}

const repoRoot = path.join(__dirname, '..', '..', '..');
loadEnvFile(path.join(repoRoot, '.env.shared'));
loadEnvFile(path.join(repoRoot, '.env.production'));
loadEnvFile(path.join(__dirname, '..', '.env.local'), { override: true });

function log(message) {
  console.log(`[Play Console Review] ${message}`);
}

function fail(message) {
  console.error(`[Play Console Review] ${message}`);
  process.exit(1);
}

function getArgValue(args, name) {
  const inline = args.find(arg => arg.startsWith(`--${name}=`));
  if (inline) return inline.slice(name.length + 3);
  const index = args.indexOf(`--${name}`);
  if (index !== -1) return args[index + 1] || '';
  return '';
}

function parseArgs() {
  const args = process.argv.slice(2);
  const action = getArgValue(args, 'action') || args.find(arg => !arg.startsWith('-')) || '';
  const developerId =
    getArgValue(args, 'developer-id') ||
    process.env.GOOGLE_PLAY_CONSOLE_DEVELOPER_ID ||
    DEFAULT_DEVELOPER_ID;
  const appId =
    getArgValue(args, 'app-id') || process.env.GOOGLE_PLAY_CONSOLE_APP_ID || DEFAULT_CONSOLE_APP_ID;
  const expectedRelease = getArgValue(args, 'expected-release') || '';
  const timeoutMs =
    Number(getArgValue(args, 'timeout-ms') || process.env.GOOGLE_PLAY_CONSOLE_TIMEOUT_MS) ||
    DEFAULT_TIMEOUT_MS;
  const json = args.includes('--json');
  const dryRun = args.includes('--dry-run');
  const statusOnly = args.includes('--status-only') || action === 'status';
  return {
    action: statusOnly ? 'status' : action,
    appId,
    developerId,
    dryRun,
    expectedRelease,
    json,
    timeoutMs,
  };
}

function resolveAglitUserDataPath() {
  if (process.env.AGLIT_USER_DATA_PATH) {
    return process.env.AGLIT_USER_DATA_PATH;
  }
  const candidates = [
    path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI'),
    path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)'),
  ];
  return candidates.find(candidate => fs.existsSync(path.join(candidate, 'ipc', 'sdk-ipc.json')));
}

function configureSdkEnv() {
  const userDataPath = resolveAglitUserDataPath();
  if (!userDataPath) {
    throw new Error('Aglit SDK IPC config not found. Start Aglit AI with browser tools enabled.');
  }
  process.env.AGLIT_USER_DATA_PATH = userDataPath;
  process.env.AGLIT_SDK_IPC_DIR ||= path.join(userDataPath, 'ipc');
  process.env.AGLIT_SDK_IPC_CONFIG_PATH ||= path.join(
    process.env.AGLIT_SDK_IPC_DIR,
    'sdk-ipc.json'
  );
  process.env.AGLIT_SDK_BYPASS_XPC ||= '1';
  process.env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK ||= '1';
}

function extractToolText(toolResult, fallback = '') {
  const content = toolResult?.content;
  if (Array.isArray(content)) {
    return content
      .filter(chunk => chunk?.type === 'text' && typeof chunk?.text === 'string')
      .map(chunk => chunk.text)
      .join('\n');
  }
  if (typeof toolResult?.text === 'string') return toolResult.text;
  if (typeof content === 'string') return content;
  return fallback;
}

function stripExecutionIdSuffix(text) {
  return String(text || '')
    .replace(/\n+\[Tool Execution ID: [^\]]+\][\s\S]*$/, '')
    .replace(/\n+Local browser frame path:[\s\S]*$/, '');
}

function parseMaybeJson(text) {
  const cleaned = stripExecutionIdSuffix(text);
  try {
    return JSON.parse(cleaned);
  } catch {
    return cleaned;
  }
}

function unwrapBrowserPayload(toolResult) {
  const text = extractToolText(toolResult, toolResult ? JSON.stringify(toolResult) : '');
  const parsed = parseMaybeJson(text);
  if (parsed && typeof parsed === 'object' && parsed.result !== undefined) {
    return parsed.result;
  }
  return parsed;
}

function pickBrowserTarget(value) {
  if (!value || typeof value !== 'object') return {};
  const candidates = [
    value,
    value.result,
    value._meta,
    value.meta,
    value.browser,
    value.target,
    value.tab,
  ].filter(candidate => candidate && typeof candidate === 'object');
  for (const candidate of candidates) {
    const tabId = candidate.tabId || candidate.targetTabId || candidate.activeTabId;
    const windowId = candidate.windowId || candidate.targetWindowId || candidate.activeWindowId;
    if (tabId || windowId) {
      return {
        tabId: tabId ? String(tabId) : '',
        windowId: windowId ? String(windowId) : '',
      };
    }
  }
  return {};
}

async function executeBrowserTool(sdk, args, timeoutMs) {
  const keepAlive = setInterval(() => {}, 1_000);
  try {
    const response = await Promise.race([
      sdk.executeTool({
        agentId: 'root-agent',
        request: {
          method: 'tools/call',
          params: {
            name: 'p1_browser',
            arguments: {
              ...args,
              browserId: args.browserId || 'chrome',
              x_aglit_ai_tool_reason:
                args.x_aglit_ai_tool_reason || 'Automate Google Play Console review submission',
              x_aglit_ai_risk_score: args.x_aglit_ai_risk_score ?? 85,
            },
          },
          _meta: { sessionId: 'hidden' },
        },
        timeoutMs,
      }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`p1_browser timed out after ${timeoutMs}ms`)), timeoutMs)
      ),
    ]);
    const toolResult = response?.data?.result ?? response?.data ?? null;
    const text = extractToolText(toolResult, toolResult ? JSON.stringify(toolResult) : '');
    if (!toolResult) {
      throw new Error('p1_browser returned no tool result.');
    }
    if (toolResult.isError === true) {
      throw new Error(text || 'p1_browser returned an error.');
    }
    return {
      payload: unwrapBrowserPayload(toolResult),
      rawResult: toolResult,
      text,
    };
  } finally {
    clearInterval(keepAlive);
  }
}

function publishingUrl({ appId, developerId }) {
  return `https://play.google.com/console/u/0/developers/${encodeURIComponent(
    developerId
  )}/app/${encodeURIComponent(appId)}/publishing`;
}

function pageSnapshotScript() {
  return `(() => {
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
    const controls = Array.from(document.querySelectorAll('button, [role="button"], a')).map((el, index) => ({
      index,
      text: normalize(el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || ''),
      disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      tag: el.tagName.toLowerCase(),
    })).filter(entry => entry.text);
    return {
      url: location.href,
      title: document.title,
      text: normalize(document.body?.innerText || '').slice(0, 30000),
      controls: controls.slice(0, 120),
    };
  })()`;
}

function clickControlScript(labels, options = {}) {
  const { preferDialog = false } = options;
  return `(() => {
    const labels = ${JSON.stringify(labels)};
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
    const matches = (text, label) => {
      if (label.startsWith('/') && label.endsWith('/')) {
        return new RegExp(label.slice(1, -1), 'i').test(text);
      }
      return text.toLowerCase().includes(label.toLowerCase());
    };
    const roots = ${preferDialog ? `[document.querySelector('[role="dialog"]'), document.body]` : `[document.body]`};
    for (const root of roots) {
      if (!root) continue;
      const controls = Array.from(root.querySelectorAll('button, [role="button"], a'));
      for (const label of labels) {
        const control = controls.find(el => {
          const text = normalize(el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('title') || '');
          const disabled = Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true');
          return !disabled && text && matches(text, label);
        });
        if (control) {
          control.scrollIntoView({ block: 'center', inline: 'center' });
          control.click();
          return { clicked: true, label, text: normalize(control.innerText || control.textContent || '') };
        }
      }
    }
    return { clicked: false, labels };
  })()`;
}

function textIncludes(snapshot, value) {
  return String(snapshot?.text || '')
    .toLowerCase()
    .includes(String(value).toLowerCase());
}

function isLoginPage(snapshot) {
  return (
    String(snapshot?.url || '').includes('accounts.google.com') ||
    (textIncludes(snapshot, 'Sign in with your Google Account') &&
      textIncludes(snapshot, 'Google Play Console'))
  );
}

async function navigateToPublishing(sdk, config) {
  const url = publishingUrl(config);
  const nav = await executeBrowserTool(
    sdk,
    {
      action: 'navigate',
      url,
      active: true,
      background: false,
      openInBackground: false,
      x_aglit_ai_tool_reason: 'Open Google Play Console Publishing overview',
      x_aglit_ai_risk_score: 15,
    },
    config.timeoutMs
  );
  const targetCandidates = [
    pickBrowserTarget(nav.payload),
    pickBrowserTarget(nav.rawResult?._meta),
    pickBrowserTarget(nav.rawResult),
  ];
  const target = targetCandidates.find(candidate => candidate.tabId || candidate.windowId) || {};
  if (target.tabId) config.tabId = target.tabId;
  if (target.windowId) config.windowId = target.windowId;
}

async function snapshot(sdk, config) {
  const result = await executeBrowserTool(
    sdk,
    {
      action: 'execute_javascript',
      code: pageSnapshotScript(),
      ...(config.tabId ? { tabId: config.tabId } : {}),
      ...(config.windowId ? { windowId: config.windowId } : {}),
      x_aglit_ai_tool_reason: 'Read Google Play Console publishing status',
      x_aglit_ai_risk_score: 15,
    },
    config.timeoutMs
  );
  const payload = result.payload;
  return payload && typeof payload === 'object' ? payload : { text: String(payload || '') };
}

async function waitFor(sdk, config, predicate, label) {
  const startedAt = Date.now();
  let last = null;
  while (Date.now() - startedAt <= config.timeoutMs) {
    last = await snapshot(sdk, config);
    if (isLoginPage(last)) {
      throw new Error('Google Play Console login is required in the browser tool profile.');
    }
    if (predicate(last)) {
      return last;
    }
    await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  throw new Error(`Timed out waiting for ${label}. Last page text: ${last?.text?.slice(0, 500)}`);
}

async function clickLabels(sdk, config, labels, options = {}) {
  const result = await executeBrowserTool(
    sdk,
    {
      action: 'execute_javascript',
      code: clickControlScript(labels, options),
      ...(config.tabId ? { tabId: config.tabId } : {}),
      ...(config.windowId ? { windowId: config.windowId } : {}),
      x_aglit_ai_tool_reason: options.reason || 'Click Google Play Console control',
      x_aglit_ai_risk_score: options.riskScore ?? 85,
    },
    config.timeoutMs
  );
  if (!result.payload?.clicked) {
    throw new Error(`Unable to click any Play Console control matching: ${labels.join(', ')}`);
  }
  return result.payload;
}

async function removeCurrentReview(sdk, config) {
  await navigateToPublishing(sdk, config);
  const current = await waitFor(
    sdk,
    config,
    page =>
      textIncludes(page, 'Publishing overview') &&
      (textIncludes(page, 'Changes in review') ||
        textIncludes(page, 'Changes not yet sent for review') ||
        textIncludes(page, 'No changes to send for review') ||
        textIncludes(page, 'When you send your changes to Google for review')),
    'Publishing overview status'
  );

  if (!textIncludes(current, 'Changes in review')) {
    return { removed: false, status: 'no_changes_in_review', snapshot: current };
  }

  await clickLabels(sdk, config, ['Remove changes'], {
    reason: 'Remove current Google Play changes in review before sending latest release',
    riskScore: 90,
  });
  await waitFor(sdk, config, page => textIncludes(page, 'Remove changes'), 'remove changes dialog');
  await clickLabels(sdk, config, ['Remove changes'], {
    preferDialog: true,
    reason: 'Confirm removing current Google Play changes in review',
    riskScore: 90,
  });
  const finalSnapshot = await waitFor(
    sdk,
    config,
    page => !textIncludes(page, 'Changes in review'),
    'Google Play changes to leave review'
  );
  return { removed: true, status: 'removed_changes_in_review', snapshot: finalSnapshot };
}

async function sendLatestForReview(sdk, config) {
  await navigateToPublishing(sdk, config);
  const ready = await waitFor(
    sdk,
    config,
    page =>
      textIncludes(page, 'Changes in review') ||
      textIncludes(page, 'Changes not yet sent for review'),
    'review-ready Publishing overview'
  );

  if (config.expectedRelease && !textIncludes(ready, config.expectedRelease)) {
    throw new Error(
      `Expected release ${config.expectedRelease} was not visible in Play Console Publishing overview.`
    );
  }

  if (textIncludes(ready, 'Changes in review')) {
    return { submitted: false, status: 'already_in_review', snapshot: ready };
  }

  await clickLabels(sdk, config, ['/Send .* change.* for review/'], {
    reason: 'Send latest Google Play production change for review',
    riskScore: 95,
  });
  await waitFor(
    sdk,
    config,
    page => textIncludes(page, 'Send changes for review'),
    'send changes confirmation dialog'
  );
  await clickLabels(sdk, config, ['Send changes for review'], {
    preferDialog: true,
    reason: 'Confirm Google Play review submission',
    riskScore: 95,
  });
  const finalSnapshot = await waitFor(
    sdk,
    config,
    page => textIncludes(page, 'Changes in review'),
    'Google Play changes in review'
  );
  if (config.expectedRelease && !textIncludes(finalSnapshot, config.expectedRelease)) {
    throw new Error(
      `Submitted review state does not show expected release ${config.expectedRelease}.`
    );
  }
  return { submitted: true, status: 'changes_in_review', snapshot: finalSnapshot };
}

async function main() {
  const config = parseArgs();
  if (!['remove-current-review', 'send-latest-for-review', 'status'].includes(config.action)) {
    fail(
      'Usage: google-play-console-review.js --action <remove-current-review|send-latest-for-review|status> [--expected-release "v1.0.148 (40)"]'
    );
  }

  if (config.dryRun) {
    const result = {
      dryRun: true,
      action: config.action,
      url: publishingUrl(config),
      expectedRelease: config.expectedRelease || null,
    };
    console.log(config.json ? JSON.stringify(result, null, 2) : result.url);
    return;
  }

  configureSdkEnv();
  const sdk = require('@aglit-ai/sdk');
  try {
    let result;
    if (config.action === 'remove-current-review') {
      result = await removeCurrentReview(sdk, config);
    } else if (config.action === 'send-latest-for-review') {
      result = await sendLatestForReview(sdk, config);
    } else {
      await navigateToPublishing(sdk, config);
      result = { status: 'read', snapshot: await snapshot(sdk, config) };
    }
    if (config.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      log(`${config.action}: ${result.status}`);
    }
  } finally {
    sdk.closeLocalSdkIpcConnections?.();
  }
}

main()
  .then(() => process.exit(0))
  .catch(err => {
    fail(err?.message || String(err));
  });
