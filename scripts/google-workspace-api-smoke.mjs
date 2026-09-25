#!/usr/bin/env node

import fs from 'fs';
import { createRequire } from 'module';
import os from 'os';
import path from 'path';

const MANAGEMENT_API_BASE = 'https://console.aglit.ai/api/users';
const OAUTH_BASE_CANDIDATES = [
  process.env.AGLIT_OAUTH_BASE_URL,
  'http://localhost:49217',
  'http://localhost:49117',
].filter(Boolean);

const REQUIRED_WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/presentations',
];
const API_ENABLEMENT_LINKS = {
  docs: 'https://console.developers.google.com/apis/api/docs.googleapis.com/overview?project=457287340016',
  sheets:
    'https://console.developers.google.com/apis/api/sheets.googleapis.com/overview?project=457287340016',
  slides:
    'https://console.developers.google.com/apis/api/slides.googleapis.com/overview?project=457287340016',
  drive:
    'https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=457287340016',
  adminApiControls: 'https://admin.google.com/ac/owl/domainwidedelegation',
};

const USER_DATA_PATHS = [
  path.join(os.homedir(), 'Library/Application Support/Aglit AI (Dev)/oauth.json'),
  path.join(os.homedir(), 'Library/Application Support/Aglit AI/oauth.json'),
];

const args = new Set(process.argv.slice(2));
const SIMULATE_NO_OAUTH = args.has('--simulate-no-oauth');
const NO_OPEN_OAUTH = args.has('--no-open-oauth');
const OPEN_RESOURCES = !args.has('--no-open-resources');
const KEEP_ARTIFACTS = args.has('--keep-artifacts');
const BROWSER_TIMEOUT_MS = 45_000;

function getArgValue(flagName) {
  const prefix = `${flagName}=`;
  const entry = process.argv.slice(2).find(arg => arg.startsWith(prefix));
  if (!entry) return '';
  return entry.slice(prefix.length).trim();
}

const SHEET_IMAGE_PATH = getArgValue('--sheet-image-path');

const nowTag = new Date().toISOString().replace(/[:.]/g, '-');
const testToken = `aglit-e2e-${nowTag}`;

function readJson(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return JSON.parse(raw);
}

function getActiveGoogleSession() {
  for (const filePath of USER_DATA_PATHS) {
    if (!fs.existsSync(filePath)) continue;
    const parsed = readJson(filePath);
    const sessions = Object.values(parsed?.sessions?.userSessions || {});
    const active = sessions
      .filter(session => session?.session?.isActive && session?.user?.provider === 'google')
      .sort(
        (a, b) =>
          new Date(b.session?.lastActivity || 0).getTime() -
          new Date(a.session?.lastActivity || 0).getTime()
      )[0];
    if (active) {
      return { filePath, session: active };
    }
  }
  return null;
}

async function getOAuthUrl() {
  for (const baseUrl of OAUTH_BASE_CANDIDATES) {
    try {
      const response = await fetch(`${baseUrl}/oauth/google/auth-url`);
      if (!response.ok) continue;
      const payload = await response.json();
      const authUrl = typeof payload?.authUrl === 'string' ? payload.authUrl : '';
      if (authUrl) {
        return { authUrl, sourceBaseUrl: baseUrl };
      }
    } catch {
      // Try next candidate.
    }
  }
  return { authUrl: '', sourceBaseUrl: '' };
}

let sdkModuleCache = null;
const nodeRequire = createRequire(import.meta.url);

function stripExecutionIdSuffix(text) {
  return String(text || '').replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function normalizeParsedResult(parsed) {
  if (typeof parsed !== 'string') {
    return parsed;
  }
  const direct = stripExecutionIdSuffix(parsed);
  try {
    return JSON.parse(direct);
  } catch {
    return direct;
  }
}

function parseToolResultJson(result) {
  const rawContent = result?.rawResult?.content?.[0];
  const textToParse =
    rawContent?.type === 'text' && rawContent?.text ? rawContent.text : (result?.response ?? '');
  const parsed = normalizeParsedResult(textToParse);
  if (typeof parsed === 'string') {
    try {
      return JSON.parse(stripExecutionIdSuffix(parsed));
    } catch {
      return parsed;
    }
  }
  return parsed;
}

function unwrapToolResult(parsed) {
  const value = parsed && typeof parsed === 'object' ? (parsed?.result ?? parsed) : parsed;
  return normalizeParsedResult(value);
}

function extractToolText(toolResult, fallback = '') {
  const content = toolResult?.content;
  if (Array.isArray(content)) {
    return content
      .filter(chunk => chunk?.type === 'text' && typeof chunk?.text === 'string')
      .map(chunk => chunk.text)
      .join('\n');
  }
  if (typeof toolResult?.text === 'string') {
    return toolResult.text;
  }
  if (typeof content === 'string') {
    return content;
  }
  return fallback;
}

function configureLocalSdkEnv() {
  if (!process.env.AGLIT_USER_DATA_PATH) {
    process.env.AGLIT_USER_DATA_PATH = path.join(
      os.homedir(),
      'Library',
      'Application Support',
      'Aglit AI (Dev)'
    );
  }
  if (!process.env.AGLIT_SDK_IPC_DIR) {
    process.env.AGLIT_SDK_IPC_DIR = path.join(process.env.AGLIT_USER_DATA_PATH, 'ipc');
  }
  if (!process.env.AGLIT_SDK_IPC_CONFIG_PATH) {
    process.env.AGLIT_SDK_IPC_CONFIG_PATH = path.join(
      process.env.AGLIT_SDK_IPC_DIR,
      'sdk-ipc.json'
    );
  }
  process.env.AGLIT_SDK_BYPASS_XPC = process.env.AGLIT_SDK_BYPASS_XPC || '1';
  process.env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK = process.env.AGLIT_SDK_ALLOW_SOCKET_FALLBACK || '1';
}

function loadSdkModule() {
  if (sdkModuleCache) {
    return sdkModuleCache;
  }
  configureLocalSdkEnv();
  try {
    sdkModuleCache = nodeRequire('@aglit-ai/sdk');
    return sdkModuleCache;
  } catch {
    const fallbackPath = path.join(process.cwd(), 'packages', 'sdk', 'dist', 'index.js');
    sdkModuleCache = nodeRequire(fallbackPath);
    return sdkModuleCache;
  }
}

function cleanupSdkConnections() {
  try {
    loadSdkModule()?.closeLocalSdkIpcConnections?.();
  } catch {
    // Best-effort SDK IPC cleanup.
  }
}

async function executeLocalTool(toolName, args) {
  const sdk = loadSdkModule();
  if (typeof sdk?.executeTool !== 'function') {
    throw new Error('SDK executeTool is unavailable for p1_browser navigation.');
  }
  const sdkResponse = await sdk.executeTool({
    agentId: 'root-agent',
    request: {
      params: {
        name: toolName,
        arguments: {
          ...args,
          x_aglit_ai_tool_reason:
            typeof args?.x_aglit_ai_tool_reason === 'string' && args.x_aglit_ai_tool_reason
              ? args.x_aglit_ai_tool_reason
              : 'Open Google Workspace resource in browser for visible live edits',
        },
      },
      _meta: { sessionId: 'hidden' },
    },
    timeoutMs: BROWSER_TIMEOUT_MS,
  });
  const toolResult = sdkResponse?.data?.result ?? sdkResponse?.data ?? null;
  const fallback = toolResult ? JSON.stringify(toolResult) : '';
  const toolText = extractToolText(toolResult, fallback);
  if (!toolResult) {
    return {
      success: false,
      error: 'Tool execution returned no result payload.',
      rawResult: sdkResponse?.data ?? null,
      response: '',
    };
  }
  if (toolResult?.isError === true) {
    return {
      success: false,
      error: toolText || 'Tool returned isError=true',
      rawResult: toolResult,
      response: toolText,
    };
  }

  return {
    success: true,
    rawResult: toolResult,
    response: toolText,
  };
}

async function navigateWithP1Browser(url) {
  const result = await executeLocalTool('p1_browser', {
    action: 'navigate',
    url,
    openInBackground: false,
    background: false,
    active: true,
    reason: 'Open Google Workspace resource for visible live edit stream',
    timeout: BROWSER_TIMEOUT_MS,
  });
  if (!result?.success) {
    return {
      opened: false,
      error: result?.error || result?.response || 'p1_browser navigate failed',
      tabId: '',
      windowId: '',
    };
  }
  const parsed = unwrapToolResult(parseToolResultJson(result));
  const parsedResult = parsed && typeof parsed?.result === 'object' ? parsed.result : {};
  const parsedMeta = parsed && typeof parsed?._meta === 'object' ? parsed._meta : {};
  const rawMeta =
    result?.rawResult?._meta && typeof result.rawResult._meta === 'object'
      ? result.rawResult._meta
      : {};
  return {
    opened: true,
    error: '',
    tabId: String(
      parsed?.tabId ||
        parsed?.targetTabId ||
        parsedResult?.tabId ||
        parsedResult?.targetTabId ||
        parsedMeta?.tabId ||
        rawMeta?.tabId ||
        ''
    ),
    windowId: String(
      parsed?.windowId || parsedResult?.windowId || parsedMeta?.windowId || rawMeta?.windowId || ''
    ),
  };
}

async function maybeOpenResource(url, summary) {
  if (!OPEN_RESOURCES || !url) {
    return false;
  }
  const nav = await navigateWithP1Browser(url).catch(error => ({
    opened: false,
    error: String(error),
    tabId: '',
    windowId: '',
  }));
  if (summary && Array.isArray(summary.openedResources)) {
    summary.openedResources.push({
      url,
      opened: nav.opened,
      tabId: nav.tabId,
      windowId: nav.windowId,
      error: nav.error || '',
    });
  }
  // Give the browser a brief moment so the tab is visible while edits happen.
  if (nav.opened) {
    await new Promise(resolve => setTimeout(resolve, 350));
  }
  return nav.opened;
}

async function closeResourceTab(tabId, windowId) {
  const normalizedTabId = String(tabId || '').trim();
  if (!normalizedTabId) {
    return {
      closed: false,
      error: 'missing_tab_id',
    };
  }
  const result = await executeLocalTool('p1_browser', {
    action: 'close_tab',
    tabId: normalizedTabId,
    ...(windowId ? { windowId: String(windowId) } : {}),
    reason: 'Close Google Workspace smoke-test tab after validation',
    timeout: BROWSER_TIMEOUT_MS,
  });
  if (!result?.success) {
    return {
      closed: false,
      error: String(result?.error || result?.response || 'close_tab_failed'),
    };
  }
  return {
    closed: true,
    error: '',
  };
}

async function closeOpenedResources(summary) {
  if (!summary || !Array.isArray(summary.openedResources)) {
    return;
  }
  const entries = [...summary.openedResources]
    .filter(entry => entry && entry.opened && entry.tabId)
    .reverse();
  summary.closedResources = [];
  for (const entry of entries) {
    try {
      const closed = await closeResourceTab(entry.tabId, entry.windowId);
      summary.closedResources.push({
        url: entry.url || '',
        tabId: entry.tabId,
        windowId: entry.windowId || '',
        closed: closed.closed,
        error: closed.error || '',
      });
    } catch (error) {
      summary.closedResources.push({
        url: entry.url || '',
        tabId: entry.tabId,
        windowId: entry.windowId || '',
        closed: false,
        error: String(error),
      });
    }
  }
}

async function refreshAccessToken(refreshToken, userEmail) {
  const response = await fetch(`${MANAGEMENT_API_BASE}/refresh-token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      refreshToken,
      provider: 'google',
      userEmail,
    }),
  });
  const text = await response.text();
  let payload = {};
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { raw: text };
  }
  if (!response.ok || !payload?.accessToken) {
    throw new Error(
      `refresh-token failed: status=${response.status} payload=${JSON.stringify(payload).slice(0, 400)}`
    );
  }
  return payload.accessToken;
}

async function googleRequest(accessToken, method, url, body, extraHeaders = {}) {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    ...extraHeaders,
  };
  if (body !== undefined && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(url, {
    method,
    headers,
    body:
      body === undefined
        ? undefined
        : headers['Content-Type']?.includes('application/json')
          ? JSON.stringify(body)
          : body,
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  return {
    ok: response.ok,
    status: response.status,
    text,
    payload,
    headers: Object.fromEntries(response.headers.entries()),
  };
}

function summarizeGoogleError(result) {
  const error =
    result?.payload?.error ||
    result?.payload ||
    (result?.text ? result.text.slice(0, 400) : 'unknown_error');
  return typeof error === 'string' ? error : JSON.stringify(error).slice(0, 400);
}

function guessMimeTypeFromPath(filePath) {
  const ext = path.extname(String(filePath || '')).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.bmp') return 'image/bmp';
  return 'application/octet-stream';
}

async function uploadLocalImageForSheet(accessToken, localPath, summary) {
  if (!localPath) {
    return {
      success: false,
      error: 'sheet_image_path_not_provided',
      fileId: '',
      publicUrl: '',
    };
  }
  if (!path.isAbsolute(localPath)) {
    return {
      success: false,
      error: 'sheet_image_path_must_be_absolute',
      fileId: '',
      publicUrl: '',
    };
  }
  if (!fs.existsSync(localPath)) {
    return {
      success: false,
      error: `sheet_image_path_not_found:${localPath}`,
      fileId: '',
      publicUrl: '',
    };
  }

  const fileName = path.basename(localPath);
  const mimeType = guessMimeTypeFromPath(localPath);
  const fileBytes = fs.readFileSync(localPath);
  const boundary = `aglit-image-${Date.now().toString(36)}`;
  const preamble =
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify({
      name: `${fileName} (${testToken})`,
      mimeType,
    }) +
    `\r\n--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n`;
  const ending = `\r\n--${boundary}--`;
  const body = Buffer.concat([
    Buffer.from(preamble, 'utf8'),
    Buffer.from(fileBytes),
    Buffer.from(ending, 'utf8'),
  ]);

  const upload = await googleRequest(
    accessToken,
    'POST',
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart',
    body,
    { 'Content-Type': `multipart/related; boundary=${boundary}` }
  );
  if (!upload.ok) {
    return {
      success: false,
      error: `image_upload_failed:${summarizeGoogleError(upload)}`,
      fileId: '',
      publicUrl: '',
    };
  }

  const fileId = String(upload?.payload?.id || '');
  if (!fileId) {
    return {
      success: false,
      error: 'image_upload_missing_file_id',
      fileId: '',
      publicUrl: '',
    };
  }

  const permission = await googleRequest(
    accessToken,
    'POST',
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/permissions`,
    { role: 'reader', type: 'anyone' }
  );

  const metadata = await googleRequest(
    accessToken,
    'GET',
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,webContentLink,webViewLink,thumbnailLink`
  );

  const publicUrl = `https://drive.google.com/uc?export=view&id=${encodeURIComponent(fileId)}`;
  summary.sheetImageUpload = {
    localPath,
    fileId,
    uploadStatus: upload.status,
    permissionStatus: permission.status,
    metadataStatus: metadata.status,
    publicUrl,
    permissionOk: permission.ok,
    webContentLink: metadata?.payload?.webContentLink || '',
    webViewLink: metadata?.payload?.webViewLink || '',
    thumbnailLink: metadata?.payload?.thumbnailLink || '',
  };
  return {
    success: true,
    error: '',
    fileId,
    publicUrl,
    permissionOk: permission.ok,
    metadata: metadata?.payload || {},
  };
}

async function getSheetCellState(accessToken, spreadsheetId, rangeA1) {
  const response = await googleRequest(
    accessToken,
    'GET',
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?ranges=${encodeURIComponent(rangeA1)}&includeGridData=true&fields=sheets(data(rowData(values(formattedValue,effectiveValue,userEnteredValue))))`
  );
  if (!response.ok) {
    return {
      ok: false,
      formattedValue: '',
      formulaValue: '',
      hasError: false,
      errorType: '',
      errorMessage: '',
    };
  }
  const cell = response?.payload?.sheets?.[0]?.data?.[0]?.rowData?.[0]?.values?.[0] || {};
  const errorValue = cell?.effectiveValue?.errorValue || null;
  return {
    ok: true,
    formattedValue: String(cell?.formattedValue || ''),
    formulaValue: String(cell?.userEnteredValue?.formulaValue || ''),
    hasError: Boolean(errorValue),
    errorType: String(errorValue?.type || ''),
    errorMessage: String(errorValue?.message || ''),
  };
}

async function enableSheetExternalUrlAccess(accessToken, spreadsheetId) {
  const response = await googleRequest(
    accessToken,
    'POST',
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
    {
      requests: [
        {
          updateSpreadsheetProperties: {
            properties: {
              importFunctionsExternalUrlAccessAllowed: true,
            },
            fields: 'importFunctionsExternalUrlAccessAllowed',
          },
        },
      ],
    }
  );
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      error: summarizeGoogleError(response),
    };
  }
  const verify = await googleRequest(
    accessToken,
    'GET',
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}?fields=properties(importFunctionsExternalUrlAccessAllowed)`
  );
  const allowed = Boolean(verify?.payload?.properties?.importFunctionsExternalUrlAccessAllowed);
  return {
    ok: verify.ok && allowed,
    status: response.status,
    verifyStatus: verify.status,
    allowed,
    error: verify.ok ? '' : summarizeGoogleError(verify),
  };
}

function buildImageFormulaUrlCandidates(fileId, uploadedMeta = {}, fallbackUrl = '') {
  const candidates = [
    uploadedMeta?.thumbnailLink || '',
    `https://drive.google.com/thumbnail?id=${encodeURIComponent(fileId)}&sz=w1000`,
    `https://drive.google.com/uc?id=${encodeURIComponent(fileId)}`,
    `https://drive.google.com/uc?export=view&id=${encodeURIComponent(fileId)}`,
    uploadedMeta?.webContentLink || '',
    fallbackUrl || '',
  ]
    .map(value => String(value || '').trim())
    .filter(Boolean);

  const seen = new Set();
  const unique = [];
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    unique.push(candidate);
  }
  return unique;
}

function deriveAccessBlockHints(summary) {
  const tests =
    summary?.tests && typeof summary.tests === 'object' ? Object.values(summary.tests) : [];
  const failedDetails = tests
    .filter(test => test && typeof test === 'object')
    .map(test => String(test.error || ''))
    .join('\n')
    .toLowerCase();
  const hasApiDisabledSignal =
    failedDetails.includes('has not been used in project') ||
    failedDetails.includes('it is disabled') ||
    failedDetails.includes('access not configured');

  if (!summary?.ready || !hasApiDisabledSignal) {
    return null;
  }

  return {
    needsUserAction: true,
    reason: 'google_workspace_api_not_enabled_or_blocked',
    message:
      'OAuth succeeded, but Google APIs are still blocked. Enable Workspace APIs in Google Cloud and confirm Admin API controls do not block the app/scopes.',
    links: API_ENABLEMENT_LINKS,
  };
}

function deriveSheetsImageAccessHints(summary) {
  const sheet = summary?.tests?.sheets_table_crud;
  if (!sheet || typeof sheet !== 'object') {
    return null;
  }
  const errorMessage = String(sheet.imageCellErrorMessage || '');
  const normalized = errorMessage.toLowerCase();
  if (!normalized.includes('allow access') || !normalized.includes('external urls')) {
    return null;
  }
  return {
    needsUserAction: true,
    reason: 'sheets_external_url_access_not_granted',
    message:
      'Google Sheets blocked external image fetch. Open the sheet in desktop browser and click "Allow access" for the IMAGE() source, then rerun.',
    sheetUrl: String(sheet.sheetUrl || ''),
    cell: 'E2',
  };
}

const rangeForText = (text, needle) => {
  const offset = text.indexOf(needle);
  if (offset < 0) return null;
  return {
    startIndex: 1 + offset,
    endIndex: 1 + offset + needle.length,
  };
};

function findBoldRunContaining(payload, expectedText) {
  const content = payload?.body?.content;
  if (!Array.isArray(content)) return false;
  for (const block of content) {
    const elements = block?.paragraph?.elements;
    if (!Array.isArray(elements)) continue;
    for (const element of elements) {
      const run = element?.textRun;
      const text = String(run?.content || '');
      const isBold = run?.textStyle?.bold === true;
      if (isBold && text.includes(expectedText)) {
        return true;
      }
    }
  }
  return false;
}

async function requestOAuth(summary, reason, errorDetail = '') {
  const { authUrl, sourceBaseUrl } = await getOAuthUrl();
  const nav =
    authUrl && !NO_OPEN_OAUTH
      ? await navigateWithP1Browser(authUrl).catch(error => ({
          opened: false,
          error: String(error),
          tabId: '',
          windowId: '',
        }))
      : { opened: false, error: '', tabId: '', windowId: '' };
  summary.ready = false;
  summary.needsUserAction = true;
  summary.reason = reason;
  summary.errorDetail = errorDetail;
  summary.oauthUrl = authUrl;
  summary.oauthUrlSource = sourceBaseUrl;
  summary.oauthUrlOpened = nav.opened;
  summary.oauthTabId = nav.tabId;
  summary.oauthWindowId = nav.windowId;
  summary.oauthOpenError = nav.error || '';
  summary.overallStatus = 'needs_user_action';
  summary.message =
    'Google OAuth is required or stale. Complete consent in browser, then rerun this E2E.';
  return null;
}

async function ensureAuthorized(summary) {
  if (SIMULATE_NO_OAUTH) {
    return requestOAuth(summary, 'simulated_no_oauth');
  }

  const active = getActiveGoogleSession();
  if (!active) {
    return requestOAuth(summary, 'no_active_google_session');
  }

  summary.tokenSource = active.filePath;
  summary.account = active.session?.user?.email || '';
  const refreshToken = active.session?.tokens?.refreshToken;
  const fallbackAccessToken = active.session?.tokens?.accessToken || '';

  let accessToken = '';
  let tokenAcquisition = 'none';
  let refreshError = '';

  if (refreshToken) {
    try {
      accessToken = await refreshAccessToken(refreshToken, summary.account);
      tokenAcquisition = 'refresh_token';
    } catch (error) {
      refreshError = String(error);
    }
  }

  if (!accessToken && fallbackAccessToken) {
    accessToken = fallbackAccessToken;
    tokenAcquisition = 'stored_access_token';
  }

  summary.tokenAcquisition = tokenAcquisition;
  summary.refreshError = refreshError;

  if (!accessToken) {
    return requestOAuth(summary, 'no_usable_access_token', refreshError);
  }

  const tokenInfo = await googleRequest(
    accessToken,
    'GET',
    `https://www.googleapis.com/oauth2/v1/tokeninfo?access_token=${encodeURIComponent(accessToken)}`
  );

  summary.tokenInfoStatus = tokenInfo.status;
  if (!tokenInfo.ok) {
    return requestOAuth(summary, 'invalid_access_token', summarizeGoogleError(tokenInfo));
  }

  const scopeString = tokenInfo?.payload?.scope || '';
  const scopeSet = new Set(String(scopeString).split(/\s+/).filter(Boolean));
  summary.scopes = Array.from(scopeSet).sort();
  summary.hasRequiredScopes = REQUIRED_WORKSPACE_SCOPES.every(scope => scopeSet.has(scope));

  if (!summary.hasRequiredScopes) {
    return requestOAuth(summary, 'missing_required_scopes');
  }

  summary.ready = true;
  return accessToken;
}

async function run() {
  const cleanupIds = [];
  const summary = {
    timestamp: new Date().toISOString(),
    tokenSource: '',
    account: '',
    ready: false,
    needsUserAction: false,
    reason: '',
    oauthUrl: '',
    oauthUrlSource: '',
    oauthUrlOpened: false,
    oauthTabId: '',
    oauthWindowId: '',
    oauthOpenError: '',
    accessHints: null,
    hasRequiredScopes: false,
    scopes: [],
    tests: {},
    cleanup: {},
    openedResources: [],
    closedResources: [],
    keepArtifacts: KEEP_ARTIFACTS,
    sheetImagePath: SHEET_IMAGE_PATH || '',
    sheetImageUpload: null,
  };

  const recordResult = (name, status, data = {}) => {
    summary.tests[name] = { status, ...data };
  };

  const accessToken = await ensureAuthorized(summary);
  if (!accessToken) {
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = 2;
    cleanupSdkConnections();
    return;
  }

  try {
    const prdTitle = `Aglit PRD E2E ${nowTag}`;
    const createDoc = await googleRequest(
      accessToken,
      'POST',
      'https://docs.googleapis.com/v1/documents',
      {
        title: prdTitle,
      }
    );

    if (!createDoc.ok) {
      recordResult('docs_prd_formatting', 'failed', {
        step: 'create_document',
        statusCode: createDoc.status,
        error: summarizeGoogleError(createDoc),
      });
    } else {
      const docId = createDoc.payload?.documentId;
      cleanupIds.push(docId);
      const docUrl = `https://docs.google.com/document/d/${encodeURIComponent(docId)}/edit`;
      const docOpened = await maybeOpenResource(docUrl, summary);
      const prdText = [
        'Product Requirements Document',
        '',
        'Objective',
        `Build a reliable Google Workspace CRUD layer for ${testToken}.`,
        '',
        'Success Metrics',
        '- 99%+ successful API writes',
        '- deterministic export/download',
        '- clear OAuth recovery',
        '',
        'Requirements',
        '1. Create and update docs',
        '2. Write and format sheets tables',
        '3. Keep tab-safe web fallbacks',
        '',
      ].join('\n');

      const boldTargets = [
        'Product Requirements Document',
        'Objective',
        'Success Metrics',
        'Requirements',
      ];
      const textStyleRequests = boldTargets
        .map(target => rangeForText(prdText, target))
        .filter(Boolean)
        .map(range => ({
          updateTextStyle: {
            range,
            textStyle: { bold: true },
            fields: 'bold',
          },
        }));

      const updateDoc = await googleRequest(
        accessToken,
        'POST',
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}:batchUpdate`,
        {
          requests: [
            {
              insertText: {
                location: { index: 1 },
                text: prdText,
              },
            },
            ...textStyleRequests,
          ],
        }
      );

      const readDoc = await googleRequest(
        accessToken,
        'GET',
        `https://docs.googleapis.com/v1/documents/${encodeURIComponent(docId)}`
      );
      const bodyVerified = readDoc.ok && JSON.stringify(readDoc.payload || {}).includes(testToken);
      const headingBoldVerified =
        readDoc.ok && findBoldRunContaining(readDoc.payload, 'Product Requirements Document');

      const exportDoc = await googleRequest(
        accessToken,
        'GET',
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(docId)}/export?mimeType=${encodeURIComponent('application/vnd.openxmlformats-officedocument.wordprocessingml.document')}`
      );

      const passed =
        updateDoc.ok && readDoc.ok && bodyVerified && headingBoldVerified && exportDoc.ok;
      recordResult('docs_prd_formatting', passed ? 'passed' : 'partial', {
        docId,
        docUrl,
        resourceOpened: docOpened,
        updateStatus: updateDoc.status,
        readStatus: readDoc.status,
        exportStatus: exportDoc.status,
        bodyVerified,
        headingBoldVerified,
        exportedBytes: exportDoc.text?.length || 0,
        exportError: exportDoc.ok ? '' : summarizeGoogleError(exportDoc),
      });
    }
  } catch (error) {
    recordResult('docs_prd_formatting', 'failed', { error: String(error) });
  }

  try {
    const createSheet = await googleRequest(
      accessToken,
      'POST',
      'https://sheets.googleapis.com/v4/spreadsheets',
      { properties: { title: `Aglit Table E2E ${nowTag}` } }
    );
    if (!createSheet.ok) {
      recordResult('sheets_table_crud', 'failed', {
        step: 'create_spreadsheet',
        statusCode: createSheet.status,
        error: summarizeGoogleError(createSheet),
      });
    } else {
      const spreadsheetId = createSheet.payload?.spreadsheetId;
      const sheetId = createSheet.payload?.sheets?.[0]?.properties?.sheetId;
      cleanupIds.push(spreadsheetId);
      const sheetUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(spreadsheetId)}/edit`;
      const sheetOpened = await maybeOpenResource(sheetUrl, summary);

      const values = [
        ['Task', 'Owner', 'Status', 'ETA'],
        ['OAuth recovery', 'Platform', 'Done', '2026-03-12'],
        ['PRD generation', 'Agent', 'Done', '2026-03-12'],
        [testToken, 'E2E', 'Verified', '2026-03-12'],
      ];

      const writeValues = await googleRequest(
        accessToken,
        'PUT',
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/A1:D4?valueInputOption=USER_ENTERED`,
        { values }
      );

      const formatHeader =
        typeof sheetId === 'number'
          ? await googleRequest(
              accessToken,
              'POST',
              `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}:batchUpdate`,
              {
                requests: [
                  {
                    repeatCell: {
                      range: {
                        sheetId,
                        startRowIndex: 0,
                        endRowIndex: 1,
                        startColumnIndex: 0,
                        endColumnIndex: 4,
                      },
                      cell: {
                        userEnteredFormat: {
                          textFormat: { bold: true },
                        },
                      },
                      fields: 'userEnteredFormat.textFormat.bold',
                    },
                  },
                  {
                    updateSheetProperties: {
                      properties: {
                        sheetId,
                        gridProperties: { frozenRowCount: 1 },
                      },
                      fields: 'gridProperties.frozenRowCount',
                    },
                  },
                ],
              }
            )
          : { ok: false, status: 0, payload: null };

      const readValues = await googleRequest(
        accessToken,
        'GET',
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/A1:D4`
      );
      const readMatrix = readValues.payload?.values || [];
      const tableVerified = JSON.stringify(readMatrix).includes(testToken);

      const exportSheet = await googleRequest(
        accessToken,
        'GET',
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(spreadsheetId)}/export?mimeType=${encodeURIComponent('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')}`
      );

      let imageSourceUrl =
        'https://www.gstatic.com/images/branding/googlelogo/1x/googlelogo_color_272x92dp.png';
      let imageFileId = '';
      let imageUploadError = '';
      let imagePermissionOk = false;
      let sheetExternalUrlAccess = {
        attempted: true,
        ok: false,
        status: 0,
        verifyStatus: 0,
        allowed: false,
        error: '',
      };
      let imageUrlCandidates = [imageSourceUrl];
      let imageFormulaAttemptResults = [];
      let selectedImageUrl = '';
      sheetExternalUrlAccess = await enableSheetExternalUrlAccess(accessToken, spreadsheetId).catch(
        error => ({
          ok: false,
          status: 0,
          verifyStatus: 0,
          allowed: false,
          error: String(error),
        })
      );
      if (SHEET_IMAGE_PATH) {
        const uploadedImage = await uploadLocalImageForSheet(
          accessToken,
          SHEET_IMAGE_PATH,
          summary
        );
        if (uploadedImage.success) {
          imageSourceUrl = uploadedImage.publicUrl;
          imageFileId = uploadedImage.fileId;
          imagePermissionOk = uploadedImage.permissionOk === true;
          imageUrlCandidates = buildImageFormulaUrlCandidates(
            uploadedImage.fileId,
            uploadedImage.metadata || {},
            uploadedImage.publicUrl
          );
          cleanupIds.push(uploadedImage.fileId);
        } else {
          imageUploadError = uploadedImage.error;
          imageUrlCandidates = [imageSourceUrl];
        }
      }

      let writeImageFormula = { ok: false, status: 0 };
      let readImageFormula = { ok: false, status: 0, payload: null };
      let imageFormulaValue = '';
      let imageCellErrorType = '';
      let imageCellErrorMessage = '';
      let imageCellHasError = true;

      for (const candidateUrl of imageUrlCandidates) {
        const imageFormula = `=IMAGE("${candidateUrl}")`;
        writeImageFormula = await googleRequest(
          accessToken,
          'PUT',
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/E2?valueInputOption=USER_ENTERED`,
          { values: [[imageFormula]] }
        );
        await new Promise(resolve => setTimeout(resolve, 1200));
        readImageFormula = await googleRequest(
          accessToken,
          'GET',
          `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/E2?valueRenderOption=FORMULA`
        );
        imageFormulaValue = String(readImageFormula?.payload?.values?.[0]?.[0] || '');
        const cellState = await getSheetCellState(accessToken, spreadsheetId, 'E2');
        imageCellHasError = cellState.hasError;
        imageCellErrorType = cellState.errorType;
        imageCellErrorMessage = cellState.errorMessage;
        imageFormulaAttemptResults.push({
          candidateUrl,
          writeStatus: writeImageFormula.status,
          readStatus: readImageFormula.status,
          formulaValue: imageFormulaValue,
          cellErrorType: imageCellErrorType,
          cellErrorMessage: imageCellErrorMessage,
          cellHasError: imageCellHasError,
        });
        if (!imageCellHasError && imageFormulaValue.startsWith('=IMAGE(')) {
          selectedImageUrl = candidateUrl;
          break;
        }
      }

      const imageInCellVerified = Boolean(selectedImageUrl);
      if (!imageInCellVerified && !imageUploadError) {
        imageUploadError = 'image_formula_render_failed_ref';
      }

      const passed =
        writeValues.ok &&
        readValues.ok &&
        tableVerified &&
        formatHeader.ok &&
        exportSheet.ok &&
        writeImageFormula.ok &&
        readImageFormula.ok &&
        sheetExternalUrlAccess.ok &&
        (!SHEET_IMAGE_PATH || (!imageUploadError && imagePermissionOk)) &&
        imageInCellVerified;
      recordResult('sheets_table_crud', passed ? 'passed' : 'partial', {
        spreadsheetId,
        sheetUrl,
        resourceOpened: sheetOpened,
        writeStatus: writeValues.status,
        formatStatus: formatHeader.status,
        readStatus: readValues.status,
        exportStatus: exportSheet.status,
        tableVerified,
        writeImageFormulaStatus: writeImageFormula.status,
        readImageFormulaStatus: readImageFormula.status,
        imageFormulaValue,
        imageSourceUrl,
        selectedImageUrl,
        imageUrlCandidates,
        imageFormulaAttemptResults,
        imageUploadError,
        imageFileId,
        imagePermissionOk,
        imageCellHasError,
        imageCellErrorType,
        imageCellErrorMessage,
        imageInCellVerified,
        sheetExternalUrlAccess,
        imageInCellMethod: SHEET_IMAGE_PATH
          ? 'uploaded local image to Drive, shared for read, then =IMAGE("drive public url")'
          : 'USER_ENTERED formula via =IMAGE("https://...")',
        exportedBytes: exportSheet.text?.length || 0,
      });
    }
  } catch (error) {
    recordResult('sheets_table_crud', 'failed', { error: String(error) });
  }

  try {
    const createSlide = await googleRequest(
      accessToken,
      'POST',
      'https://slides.googleapis.com/v1/presentations',
      { title: `Aglit Slides E2E ${nowTag}` }
    );
    if (!createSlide.ok) {
      recordResult('slides_text_crud', 'failed', {
        step: 'create_presentation',
        statusCode: createSlide.status,
        error: summarizeGoogleError(createSlide),
      });
    } else {
      const presentationId = createSlide.payload?.presentationId;
      cleanupIds.push(presentationId);
      const slidesUrl = `https://docs.google.com/presentation/d/${encodeURIComponent(presentationId)}/edit`;
      const slidesOpened = await maybeOpenResource(slidesUrl, summary);
      const slideId = `slide_${Date.now()}`;
      const shapeId = `shape_${Date.now()}`;
      const slideText = `Slides API smoke ${testToken}`;
      const updateSlide = await googleRequest(
        accessToken,
        'POST',
        `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(presentationId)}:batchUpdate`,
        {
          requests: [
            {
              createSlide: {
                objectId: slideId,
                slideLayoutReference: { predefinedLayout: 'BLANK' },
              },
            },
            {
              createShape: {
                objectId: shapeId,
                shapeType: 'TEXT_BOX',
                elementProperties: {
                  pageObjectId: slideId,
                  size: {
                    height: { magnitude: 220, unit: 'PT' },
                    width: { magnitude: 500, unit: 'PT' },
                  },
                  transform: {
                    scaleX: 1,
                    scaleY: 1,
                    translateX: 60,
                    translateY: 80,
                    unit: 'PT',
                  },
                },
              },
            },
            { insertText: { objectId: shapeId, insertionIndex: 0, text: slideText } },
          ],
        }
      );

      const readSlide = await googleRequest(
        accessToken,
        'GET',
        `https://slides.googleapis.com/v1/presentations/${encodeURIComponent(presentationId)}`
      );
      const slideVerified = JSON.stringify(readSlide.payload || {}).includes(slideText);
      const exportSlides = await googleRequest(
        accessToken,
        'GET',
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(presentationId)}/export?mimeType=${encodeURIComponent('application/vnd.openxmlformats-officedocument.presentationml.presentation')}`
      );
      recordResult(
        'slides_text_crud',
        updateSlide.ok && readSlide.ok && slideVerified && exportSlides.ok ? 'passed' : 'partial',
        {
          presentationId,
          slidesUrl,
          resourceOpened: slidesOpened,
          updateStatus: updateSlide.status,
          readStatus: readSlide.status,
          exportStatus: exportSlides.status,
          slideVerified,
          exportedBytes: exportSlides.text?.length || 0,
        }
      );
    }
  } catch (error) {
    recordResult('slides_text_crud', 'failed', { error: String(error) });
  }

  if (!KEEP_ARTIFACTS) {
    for (const fileId of cleanupIds.filter(Boolean)) {
      try {
        const deleted = await googleRequest(
          accessToken,
          'DELETE',
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`
        );
        summary.cleanup[fileId] = deleted.ok ? 'deleted' : `delete_failed_${deleted.status}`;
      } catch (error) {
        summary.cleanup[fileId] = `delete_error_${String(error)}`;
      }
    }
  } else {
    summary.cleanup = { skipped: true, reason: 'keep_artifacts_enabled' };
    summary.createdArtifactIds = cleanupIds.filter(Boolean);
  }
  await closeOpenedResources(summary);

  const testStatuses = Object.values(summary.tests).map(test => test?.status);
  const accessHints = deriveAccessBlockHints(summary);
  const sheetImageAccessHints = deriveSheetsImageAccessHints(summary);
  if (accessHints) {
    summary.needsUserAction = true;
    summary.reason = accessHints.reason;
    summary.message = accessHints.message;
    summary.accessHints = accessHints;
  }
  if (sheetImageAccessHints) {
    summary.needsUserAction = true;
    summary.reason = sheetImageAccessHints.reason;
    summary.message = sheetImageAccessHints.message;
    summary.sheetImageAccessHints = sheetImageAccessHints;
  }
  summary.overallStatus = testStatuses.every(status => status === 'passed') ? 'passed' : 'failed';
  console.log(JSON.stringify(summary, null, 2));
  if (summary.overallStatus !== 'passed') {
    process.exitCode = 1;
  }
  cleanupSdkConnections();
}

run().catch(error => {
  cleanupSdkConnections();
  console.error(
    JSON.stringify(
      {
        overallStatus: 'failed',
        error: String(error),
      },
      null,
      2
    )
  );
  process.exitCode = 1;
});
