#!/usr/bin/env -S npx ts-node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { resolveToolInput } from '../custom_meridian_app/shared/args.js';
import { runTool, sleep, unwrapToolResult } from '../custom_meridian_app/shared/runtime.js';
import { runAskMeridianAction } from './actions/ask-meridian.js';

type MeridianAiAction = 'ask_meridian';

type MeridianAiInput = {
  action: MeridianAiAction;
  message?: string;
  appPath?: string;
  bundleId?: string;
  waitMs?: number;
};

type MeridianAiOutput = {
  success: boolean;
  action: MeridianAiAction;
  appPath: string;
  bundleId?: string;
  windowId?: string;
  sentMessage?: string;
  inputClick?: {
    x: number;
    y: number;
    screenshotWidth?: number;
    screenshotHeight?: number;
  };
  evidence?: {
    beforeSessionAssetUri?: string;
    afterSessionAssetUri?: string;
    beforeLocalPath?: string;
    afterLocalPath?: string;
  };
  error?: string;
};

type BrowserFrameRef = {
  sessionAssetUri?: string;
  localPath?: string;
};

const DEFAULT_APP_PATH = '/Applications/Meridian.app';
const DEFAULT_BUNDLE_ID = 'com.meridian.desktop';
const DEFAULT_WAIT_MS = 1200;
const MAX_WAIT_MS = 10000;

const parseString = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

const parseNumber = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
};

const normalizeInput = (raw: Record<string, unknown>): MeridianAiInput => {
  const action = (parseString(raw.action) || 'ask_meridian') as MeridianAiAction;
  if (action !== 'ask_meridian') {
    throw new Error(`Unsupported action "${action}".`);
  }

  const waitMs = parseNumber(raw.waitMs);

  return {
    action,
    message: parseString(raw.message),
    appPath: parseString(raw.appPath) || DEFAULT_APP_PATH,
    bundleId: parseString(raw.bundleId),
    waitMs: waitMs !== undefined ? Math.max(0, Math.min(waitMs, MAX_WAIT_MS)) : DEFAULT_WAIT_MS,
  };
};

const resolveBundleId = (appPath: string, preferredBundleId?: string): string => {
  if (preferredBundleId) return preferredBundleId;

  try {
    const output = execFileSync('mdls', ['-name', 'kMDItemCFBundleIdentifier', '-raw', appPath], {
      encoding: 'utf8',
    }).trim();

    if (!output || output === '(null)') {
      return DEFAULT_BUNDLE_ID;
    }

    return output;
  } catch {
    return DEFAULT_BUNDLE_ID;
  }
};

const openMeridianApp = (appPath: string): void => {
  spawnSync('open', ['-g', '-a', appPath], {
    stdio: 'ignore',
  });
};

const extractFrameRef = (result: unknown): BrowserFrameRef => {
  if (!result || typeof result !== 'object') return {};
  const typed = result as {
    _meta?: {
      latestFramePath?: unknown;
      latestFrameHostPath?: unknown;
      localScreenshotPath?: unknown;
    };
    content?: unknown;
  };

  const meta = typed._meta;
  const directSessionAsset = parseString(meta?.latestFramePath);
  const directLocalPath =
    parseString(meta?.latestFrameHostPath) || parseString(meta?.localScreenshotPath);
  if (directSessionAsset || directLocalPath) {
    return {
      sessionAssetUri: directSessionAsset,
      localPath: directLocalPath,
    };
  }

  const content = Array.isArray(typed.content) ? typed.content : [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    const typedItem = item as {
      type?: unknown;
      uri?: unknown;
      _meta?: { localPath?: unknown; sessionAssetUri?: unknown };
    };
    const itemType = parseString(typedItem.type);
    if (itemType !== 'resource_link') continue;

    const localPath = parseString(typedItem._meta?.localPath);
    const sessionAssetUri =
      parseString(typedItem._meta?.sessionAssetUri) || parseString(typedItem.uri);

    if (localPath || sessionAssetUri) {
      return {
        localPath,
        sessionAssetUri,
      };
    }
  }

  return {};
};

const readPngSize = (filePath: string | undefined): { width?: number; height?: number } => {
  if (!filePath) return {};
  try {
    const buffer = fs.readFileSync(filePath);
    if (buffer.length < 24) return {};

    const isPng =
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a;

    if (!isPng) return {};

    return {
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20),
    };
  } catch {
    return {};
  }
};

const computeInputClick = (width?: number, height?: number): { x: number; y: number } => {
  const safeWidth = width && width > 0 ? width : 1366;
  const safeHeight = height && height > 0 ? height : 768;

  // Bottom-right chat input area in Meridian's right panel.
  const x = Math.round(safeWidth * 0.86);
  const y = Math.round(safeHeight * 0.92);
  return { x, y };
};

const askMeridian = async (input: MeridianAiInput): Promise<MeridianAiOutput> => {
  if (!input.message) {
    return {
      success: false,
      action: 'ask_meridian',
      appPath: input.appPath || DEFAULT_APP_PATH,
      error: 'message is required for ask_meridian action',
    };
  }

  const appPath = input.appPath || DEFAULT_APP_PATH;
  const bundleId = resolveBundleId(appPath, input.bundleId);

  openMeridianApp(appPath);
  await sleep(800);

  const openResponse = await runTool({
    toolName: 'p1_desktop',
    args: { action: 'open', appId: bundleId },
    reason: 'Open Meridian app and resolve its real window id',
  });
  const openResult = unwrapToolResult(openResponse) || {};
  const windowId = parseString(openResult.windowId);
  if (!windowId) {
    throw new Error('Meridian open did not return a real windowId.');
  }

  const attachResponse = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'attach_debugger',
      windowId,
      openInBackground: true,
      background: true,
      active: false,
    },
    reason: 'Attach browser automation to the real Meridian window via CDP',
  });
  const attachResult = unwrapToolResult(attachResponse) || {};
  const browserSessionId = parseString(attachResult.sessionId);

  const beforeViewResponse = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'view',
      windowId,
      ...(browserSessionId ? { sessionId: browserSessionId } : {}),
    },
    reason: 'Capture Meridian view before sending message',
  });

  const beforeView = extractFrameRef(unwrapToolResult(beforeViewResponse));
  const imageSize = readPngSize(beforeView.localPath);
  const clickTarget = computeInputClick(imageSize.width, imageSize.height);

  await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'click',
      windowId,
      ...(browserSessionId ? { sessionId: browserSessionId } : {}),
      x: clickTarget.x,
      y: clickTarget.y,
      ...(imageSize.width && imageSize.height
        ? { screenshotWidth: imageSize.width, screenshotHeight: imageSize.height }
        : {}),
    },
    reason: 'Focus Meridian chat input in right panel',
  });

  await sleep(250);

  await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'type_text',
      windowId,
      ...(browserSessionId ? { sessionId: browserSessionId } : {}),
      text: input.message,
      submit_command: true,
    },
    reason: 'Type and submit message to Meridian input',
  });

  await sleep(input.waitMs ?? DEFAULT_WAIT_MS);

  const afterViewResponse = await runTool({
    toolName: 'p1_browser',
    args: {
      action: 'view',
      windowId,
      ...(browserSessionId ? { sessionId: browserSessionId } : {}),
    },
    reason: 'Capture Meridian view after message submission',
  });

  const afterView = extractFrameRef(unwrapToolResult(afterViewResponse));

  return {
    success: true,
    action: 'ask_meridian',
    appPath,
    bundleId,
    windowId,
    sentMessage: input.message,
    inputClick: {
      x: clickTarget.x,
      y: clickTarget.y,
      screenshotWidth: imageSize.width,
      screenshotHeight: imageSize.height,
    },
    evidence: {
      beforeSessionAssetUri: beforeView.sessionAssetUri,
      afterSessionAssetUri: afterView.sessionAssetUri,
      beforeLocalPath: beforeView.localPath,
      afterLocalPath: afterView.localPath,
    },
  };
};

const outputJson = (payload: MeridianAiOutput): void => {
  console.log(JSON.stringify(payload, null, 2));
};

async function main(): Promise<void> {
  const rawInput = resolveToolInput();
  const input = normalizeInput(rawInput);

  try {
    const output = await runAskMeridianAction({ input, askMeridian });
    outputJson(output);
    process.exit(output.success ? 0 : 1);
  } catch (error) {
    const failure: MeridianAiOutput = {
      success: false,
      action: input.action,
      appPath: input.appPath || DEFAULT_APP_PATH,
      error: error instanceof Error ? error.message : String(error),
    };
    outputJson(failure);
    process.exit(1);
  }
}

main().catch(error => {
  const failure: MeridianAiOutput = {
    success: false,
    action: 'ask_meridian',
    appPath: DEFAULT_APP_PATH,
    error: error instanceof Error ? error.message : String(error),
  };
  outputJson(failure);
  process.exit(1);
});
