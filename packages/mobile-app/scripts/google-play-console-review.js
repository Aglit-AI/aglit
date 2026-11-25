#!/usr/bin/env node

/**
 * Google Play Console review-state automation via the Aglit browser tool.
 *
 * Android Publisher API can upload and commit edits, but some account states require
 * the final "send for review" action in Play Console. This helper uses p1_browser_use
 * through the local Aglit SDK/browser runtime instead of embedding a separate
 * browser automation stack.
 */

const fs = require('fs');
const { randomUUID } = require('crypto');
const os = require('os');
const { isHighRiskScore } = require('@aglit-ai/runtime-api/provider/approval-policy');
const path = require('path');
const {operatorConfigurationRoots,readOperatorFile}=require('../../../scripts/deploy/pipeline-operator-config.cjs');
const operatorRoots=operatorConfigurationRoots({sourceRoot:path.resolve(__dirname,'../../..'),packagePath:'packages/mobile-app'});

const DEFAULT_DEVELOPER_ID = '6130251203413683381';
const DEFAULT_CONSOLE_APP_ID = '4974019664912457771';
const DEFAULT_TIMEOUT_MS = 120_000;
const POLL_INTERVAL_MS = 2_000;
// Keep browser ownership in one auditable SDK session across this helper's calls.
const browserToolSessionId = process.env.AGLIT_SESSION_ID?.trim() || `play-review-${randomUUID()}`;
const TRACK_PATHS = {
  closed: 'tracks/closed-testing',
  internal: 'tracks/internal-testing',
  open: 'tracks/open-testing',
  production: 'tracks/production',
};

function loadEnvFile(envPath, options = {}) {
  const { override = false } = options;
  if (!fs.existsSync(envPath)) return;
  const envContent = readOperatorFile(envPath,{bound:operatorRoots.bound}).toString('utf8');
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
loadEnvFile(path.join(operatorRoots.operatorRoot, '.env.shared'));
loadEnvFile(path.join(operatorRoots.operatorRoot, '.env.production'));
loadEnvFile(path.join(operatorRoots.operatorPackageRoot, '.env.local'), { override: true });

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
  const existingVersionCode = getArgValue(args, 'existing-version-code') || '';
  const artifactPath = getArgValue(args, 'artifact') || '';
  const releaseName = getArgValue(args, 'release-name') || '';
  const releaseNotes = getArgValue(args, 'release-notes') || '';
  const track = (getArgValue(args, 'track') || process.env.GOOGLE_PLAY_TRACK || 'internal').trim();
  const tabId = getArgValue(args, 'tab-id') || '';
  const timeoutMs =
    Number(getArgValue(args, 'timeout-ms') || process.env.GOOGLE_PLAY_CONSOLE_TIMEOUT_MS) ||
    DEFAULT_TIMEOUT_MS;
  const windowId = getArgValue(args, 'window-id') || '';
  if (windowId && !tabId) throw new Error('Use --tab-id with an exact native tab ID; Chrome window IDs are not native tab handles.');
  const json = args.includes('--json');
  const dryRun = args.includes('--dry-run');
  const statusOnly = args.includes('--status-only') || action === 'status';
  return {
    action: statusOnly ? 'status' : action,
    appId,
    artifactPath,
    developerId,
    dryRun,
    expectedRelease,
    existingVersionCode,
    json,
    releaseName,
    releaseNotes,
    track,
    tabId,
    timeoutMs,
    windowId,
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
  const metadata = toolResult?._meta;
  let value;
  if (metadata && Object.prototype.hasOwnProperty.call(metadata, 'returnValue')) {
    value = metadata.returnValue;
  } else {
    value = toolResult?.structuredContent ?? metadata?.structuredResponse;
    if (value === undefined) {
      value = parseMaybeJson(extractToolText(toolResult, toolResult ? JSON.stringify(toolResult) : ''));
    }
  }
  while (value && typeof value === 'object' && Object.prototype.hasOwnProperty.call(value, 'result')) {
    value = value.result;
  }
  return value;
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
  let timeout;
  try {
    const response = await Promise.race([
      sdk.executeNativeControl({
        toolName: 'p1_browser_use', employeeId: 'root-agent', sessionId: browserToolSessionId,
        args: { ...args, ...(isHighRiskScore(Number(args.x_aglit_ai_risk_score ?? 85)) ? { x_aglit_ai_approval_request: args.x_aglit_ai_approval_request || `Approve this Play Console action: ${args.x_aglit_ai_tool_reason || args.action}?` } : {}) }, reason: args.x_aglit_ai_tool_reason || 'Automate Google Play Console review submission',
        timeoutMs,
      }),
      new Promise((_, reject) =>
        timeout = setTimeout(() => reject(new Error(`p1_browser_use timed out after ${timeoutMs}ms`)), timeoutMs)
      ),
    ]);
    const toolResult = sdk.unwrapNativeControlResult(response);
    const text = extractToolText(toolResult, toolResult ? JSON.stringify(toolResult) : '');
    if (!toolResult) {
      throw new Error('p1_browser_use returned no tool result.');
    }
    if (toolResult.isError === true) {
      throw new Error(text || 'p1_browser_use returned an error.');
    }
    return {
      payload: toolResult.returnValue ?? toolResult.result ?? unwrapBrowserPayload(toolResult),
      rawResult: toolResult,
      text,
    };
  } finally {
    clearInterval(keepAlive);
    clearTimeout(timeout);
  }
}

function publishingUrl({ appId, developerId }) {
  return `https://play.google.com/console/u/0/developers/${encodeURIComponent(
    developerId
  )}/app/${encodeURIComponent(appId)}/publishing`;
}

function trackConsolePath(track) {
  return TRACK_PATHS[track] || TRACK_PATHS.internal;
}

function trackDisplayName(track) {
  switch (track) {
    case 'production':
      return 'production';
    case 'open':
      return 'open testing';
    case 'closed':
      return 'closed testing';
    case 'internal':
    default:
      return 'internal testing';
  }
}

function trackCreateUrl({ appId, developerId, track }) {
  return `https://play.google.com/console/u/0/developers/${encodeURIComponent(
    developerId
  )}/app/${encodeURIComponent(appId)}/${trackConsolePath(track)}`;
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
    const fileInputs = Array.from(document.querySelectorAll('input[type="file"]')).map((el, index) => ({
      index,
      accept: el.accept || '',
      disabled: Boolean(el.disabled),
      hidden: el.offsetParent === null,
      multiple: Boolean(el.multiple),
    }));
    const fields = Array.from(
      document.querySelectorAll('input:not([type="file"]), textarea, [contenteditable="true"]')
    ).map((el, index) => ({
      index,
      ariaLabel: normalize(el.getAttribute('aria-label') || ''),
      name: normalize(el.getAttribute('name') || ''),
      placeholder: normalize(el.getAttribute('placeholder') || ''),
      role: normalize(el.getAttribute('role') || ''),
      tag: el.tagName.toLowerCase(),
      valueLength:
        typeof el.value === 'string' ? el.value.length : normalize(el.textContent || '').length,
    }));
    return {
      url: location.href,
      title: document.title,
      fileInputs: fileInputs.slice(0, 20),
      fields: fields.slice(0, 40),
      text: normalize(document.body?.innerText || '').slice(0, 30000),
      controls: controls.slice(0, 120),
    };
  })()`;
}

function selectBundleFromLibraryScript(versionCode) {
  return `(() => {
    const wanted = ${JSON.stringify(String(versionCode || '').trim())};
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
    const dialog = document.querySelector('[role="dialog"]') || document.body;
    const rows = Array.from(dialog.querySelectorAll('tr, [role="row"]'));
    if (!/^\\d+$/.test(wanted)) return { success: false, error: 'Invalid version code' };
    const matches = rows.filter(row => normalize(row.innerText || '').split(/\\D+/).includes(wanted));
    if (matches.length !== 1) return { success: false, error: 'Version code must identify one library row' };
    const targetRow = matches[0];
    if (!targetRow) {
      return { success: false, error: 'Version code not found in library: ' + wanted };
    }
    const checkbox = targetRow.querySelector('input[type="checkbox"]');
    if (checkbox && !checkbox.checked) {
      aglitNativeClick(checkbox);
    } else if (!checkbox) {
      aglitNativeClick(targetRow);
    }
    return { success: true, versionCode: wanted };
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
          aglitNativeClick(control);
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
  return navigateToUrl(sdk, config, url, 'Open Google Play Console Publishing overview');
}

async function navigateToUrl(sdk, config, url, reason) {
  const nav = await executeBrowserTool(
    sdk,
    {
      action: 'navigate',
      browserType: 'chrome',
      url,
      ...(config.windowId ? { windowId: config.windowId } : {}),
      ...(config.tabId ? { tabId: config.tabId } : {}),
      openInBackground: true,
      x_aglit_ai_tool_reason: reason,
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

function hasEnabledControl(snapshot, matcher) {
  return Array.isArray(snapshot?.controls)
    ? snapshot.controls.some(control => {
        const text = String(control?.text || '');
        const matches =
          typeof matcher === 'string'
            ? text.toLowerCase().includes(matcher.toLowerCase())
            : matcher.test(text);
        return matches && control.disabled !== true;
      })
    : false;
}

function fieldFillScript(label, value) {
  return `(() => {
    const labelText = ${JSON.stringify(label)};
    const nextValue = ${JSON.stringify(value)};
    const normalize = value => String(value || '').replace(/\\s+/g, ' ').trim();
    const fields = Array.from(document.querySelectorAll('input, textarea, [contenteditable="true"]'));
    let field = fields.find(el => el.getAttribute('aria-label') === labelText);
    if (!field) {
      const nodes = Array.from(document.querySelectorAll('label,div,span')).filter(el => normalize(el.textContent) === labelText);
      const candidates = new Set();
      for (const node of nodes) {
        if (node.control) candidates.add(node.control);
        for (let container = node.closest('div'); container; container = container.parentElement?.closest('div')) {
          const editable = container.querySelector('input,textarea,[contenteditable="true"]');
          if (editable) { candidates.add(editable); break; }
        }
      }
      if (candidates.size === 1) field = Array.from(candidates)[0];
    }
    if (!field) return { success: false, error: 'Editable field not found: ' + labelText };
    aglitNativeFill(field, nextValue);
    return { success: true };
  })()`;
}

async function fillField(sdk, config, label, value) {
  const result = await executeBrowserTool(
    sdk,
    {
      action: 'execute_javascript',
      code: fieldFillScript(label, value),
      ...(config.tabId ? { tabId: config.tabId } : {}),
      x_aglit_ai_tool_reason: `Populate Google Play Console field: ${label}`,
      x_aglit_ai_risk_score: 65,
    },
    config.timeoutMs
  );
  if (!result.payload?.success) {
    throw new Error(result.payload?.error || `Failed to fill field ${label}`);
  }
}

async function selectBundleFromLibrary(sdk, config, versionCode) {
  const result = await executeBrowserTool(
    sdk,
    {
      action: 'execute_javascript',
      code: selectBundleFromLibraryScript(versionCode),
      ...(config.tabId ? { tabId: config.tabId } : {}),
      x_aglit_ai_tool_reason: `Select Play Console bundle ${versionCode} from library`,
      x_aglit_ai_risk_score: 70,
    },
    config.timeoutMs
  );
  if (!result.payload?.success) {
    throw new Error(result.payload?.error || `Failed to select version code ${versionCode} from library`);
  }
  await clickLabels(sdk, config, ['Add to release'], { preferDialog: true, riskScore: 70 });
}

async function selectFile(sdk, config, filePath, selector = 'input[type="file"]') {
  const observed = await executeBrowserTool(sdk, {
    action: 'execute_javascript', tabId: config.tabId,
    code: `(() => {
      const inputs = Array.from(document.querySelectorAll(${JSON.stringify(selector)}));
      if (inputs.length !== 1) throw new Error('Upload requires one observed file input');
      const input = inputs[0];
      const visible = el => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      let trigger = visible(input) ? input : Array.from(input.labels || []).find(visible);
      if (!trigger) {
        const buttons = Array.from(document.querySelectorAll('button,[role="button"]')).filter(el =>
          visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true' &&
          /^upload$/i.test(String(el.innerText || el.textContent || el.getAttribute('aria-label') || '').trim()));
        if (buttons.length === 1) trigger = buttons[0];
      }
      if (!trigger) throw new Error('No unique visible upload trigger');
      const parts = [];
      for (let el = trigger; el && el !== document.documentElement; el = el.parentElement) {
        const peers = Array.from(el.parentElement?.children || []).filter(peer => peer.tagName === el.tagName);
        parts.unshift(el.tagName.toLowerCase() + ':nth-of-type(' + (peers.indexOf(el) + 1) + ')');
      }
      return {selector:'html > ' + parts.join(' > ')};
    })()`,
    x_aglit_ai_tool_reason: 'Resolve the observed Play Console upload trigger', x_aglit_ai_risk_score: 15,
  }, config.timeoutMs);
  if (!observed.payload?.selector) throw new Error('Upload trigger was not observed');
  return executeBrowserTool(sdk, {
    action: 'select_file', filePath, selector: observed.payload.selector, tabId: config.tabId,
    x_aglit_ai_tool_reason: 'Upload Android app bundle to Google Play Console', x_aglit_ai_risk_score: 70,
  }, Math.max(config.timeoutMs, 180_000));
}

async function snapshot(sdk, config) {
  if (!config.tabId && !config.windowId) {
    await navigateToUrl(
      sdk,
      config,
      trackCreateUrl(config),
      `Open Google Play Console ${trackDisplayName(config.track)} page for snapshot`
    );
  }
  const result = await executeBrowserTool(
    sdk,
    {
      action: 'execute_javascript',
      code: pageSnapshotScript(),
      ...(config.tabId ? { tabId: config.tabId } : {}),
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

async function prepareTrackDraft(sdk, config) {
  if (!config.artifactPath && !config.existingVersionCode) {
    throw new Error('--artifact or --existing-version-code is required for prepare-track-draft');
  }
  const trackName = trackDisplayName(config.track);

  const isDraftPage = page =>
    textIncludes(page, `Create ${trackName} release`) ||
    textIncludes(page, 'Prepare release') ||
    hasEnabledControl(page, /upload/i) ||
    String(page?.url || '').includes('/prepare');
  const isTrackPage = page =>
    textIncludes(page, trackName) &&
    hasEnabledControl(page, /Create new release/i) &&
    !String(page?.url || '').includes('/prepare');

  let current = null;
  try {
    current = await snapshot(sdk, config);
  } catch {
    current = null;
  }

  if (!isDraftPage(current) && !isTrackPage(current)) {
    await navigateToUrl(
      sdk,
      config,
      trackCreateUrl(config),
      `Open Google Play Console ${trackName} release flow`
    );
    current = await snapshot(sdk, config);
  }

  if (isTrackPage(current)) {
    await clickLabels(sdk, config, ['Create new release'], {
      reason: `Open new ${trackName} release draft`,
      riskScore: 85,
    });
  }

  await waitFor(sdk, config, isDraftPage, 'release draft page');

  if (config.existingVersionCode) {
    await clickLabels(sdk, config, ['Add from library'], {
      reason: 'Open Play Console bundle library',
      riskScore: 70,
    });
    await waitFor(
      sdk,
      config,
      page => textIncludes(page, 'Add app bundle from library'),
      'Play Console bundle library dialog'
    );
    await selectBundleFromLibrary(sdk, config, config.existingVersionCode);
  } else {
    await selectFile(sdk, config, config.artifactPath, 'input[type="file"][accept=".aab"]');
    await clickLabels(sdk, config, ['Save'], {
      preferDialog: true,
      reason: 'Confirm Play Console app bundle upload',
      riskScore: 85,
    });
  }

  if (config.releaseName) {
    await fillField(sdk, config, 'Release name', config.releaseName);
  }
  if (config.releaseNotes) {
    await fillField(sdk, config, 'Release notes', config.releaseNotes);
  }

  const ready = await waitFor(
    sdk,
    config,
    page =>
      hasEnabledControl(page, /^Next$/i) ||
      textIncludes(page, 'Foreground Service') ||
      textIncludes(page, 'App content'),
    'release draft to finish upload or surface a policy gate'
  );

  if (textIncludes(ready, 'Foreground Service') || textIncludes(ready, 'foreground service')) {
    return {
      status: 'blocked_by_foreground_service_declaration',
      snapshot: ready,
    };
  }

  if (!hasEnabledControl(ready, /^Next$/i)) {
    return {
      status: 'draft_ready_but_next_unavailable',
      snapshot: ready,
    };
  }

  await clickLabels(sdk, config, ['Next'], {
    reason: 'Advance Play Console release draft to preview',
    riskScore: 85,
  });

  const preview = await waitFor(
    sdk,
    config,
    page =>
      textIncludes(page, 'Preview and confirm') ||
      textIncludes(page, 'Need attention') ||
      textIncludes(page, 'Foreground Service'),
    'release preview or policy gate'
  );

  return {
    status:
      textIncludes(preview, 'Foreground Service') || textIncludes(preview, 'Need attention')
        ? 'preview_blocked_by_policy_gate'
        : 'preview_ready',
    snapshot: preview,
  };
}

async function main() {
  const config = parseArgs();
  if (
    ![
      'remove-current-review',
      'send-latest-for-review',
      'prepare-internal-draft',
      'prepare-track-draft',
      'snapshot',
      'status',
    ].includes(config.action)
  ) {
    fail(
      'Usage: google-play-console-review.js --action <remove-current-review|send-latest-for-review|prepare-track-draft|snapshot|status> [--track production] [--expected-release "v1.0.148 (40)"] [--artifact /abs/path/app-release.aab]'
    );
  }

  if (config.dryRun) {
    const url =
      config.action === 'remove-current-review' || config.action === 'send-latest-for-review'
        ? publishingUrl(config)
        : trackCreateUrl(config);
    const result = {
      dryRun: true,
      action: config.action,
      url,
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
    } else if (config.action === 'prepare-internal-draft' || config.action === 'prepare-track-draft') {
      result = await prepareTrackDraft(sdk, config);
    } else if (config.action === 'snapshot') {
      result = { status: 'snapshot', snapshot: await snapshot(sdk, config) };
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

if (require.main === module) {
  main()
    .then(() => process.exit(0))
    .catch(err => {
      fail(err?.message || String(err));
    });
}

module.exports = { navigateToUrl, snapshot, selectFile };
