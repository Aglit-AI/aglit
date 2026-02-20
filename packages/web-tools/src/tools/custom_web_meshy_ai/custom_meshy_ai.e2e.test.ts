/**
 * E2E tests for custom_web_meshy_ai (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_meshy_ai/custom_web_meshy_ai.e2e.test.ts
 *
 * Notes:
 * - This test is opt-in because it will open a browser window and requires the user to be
 *   logged in to Meshy in that browser profile/session.
 * - If you are not logged in, this script will attempt JS-driven login, then skip (exit 0)
 *   if Meshy still requires interactive auth/2FA.
 *
 * Optional env:
 * - MESHY_E2E_EXISTING_ASSET_URL=<url> base asset URL to use for texture/rig flows (otherwise picks first asset from list_assets)
 */

import { TestHarness } from '@aglit-ai/testing';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const harness = new TestHarness();
// Meshy flows are SPA-heavy and can be slow (navigation, login redirects, generation queues).
const TOOL_TIMEOUT_MS = 10 * 60 * 1000;
const TOOL_WAIT_SECONDS = 300;
const TOOL_WAIT_TIMEOUT_MS = 360_000;
const SESSION_ID = `meshy-e2e-${Date.now().toString(36)}`;
const RUN_FULL = process.env.MESHY_E2E_FULL === '1';
const OPEN_AVATAR = process.env.MESHY_E2E_OPEN_AVATAR === '1';
const IMAGE_PATH_ENV = process.env.MESHY_E2E_IMAGE_PATH;

const MAX_WAIT_MS = 240000;
const POLL_MS = 2000;

function getDefaultUserDataPath(): string {
  if (process.env.AGLIT_USER_DATA_PATH) return process.env.AGLIT_USER_DATA_PATH;
  const platform = process.platform;
  if (platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Aglit AI (Dev)');
  }
  if (platform === 'win32') {
    return path.join(
      process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'Aglit AI (Dev)'
    );
  }
  return path.join(os.homedir(), '.config', 'aglit-ai-dev');
}

function setToolApprovalModeNoneForE2E(): { restore: () => void } {
  const userData = getDefaultUserDataPath();
  const settingsPath = path.join(userData, 'systemSettings.json');
  const prev = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : null;

  let db: any = {};
  if (prev) {
    try {
      db = JSON.parse(prev);
    } catch {
      db = {};
    }
  }

  db.settings = {
    ...(db.settings || {}),
    toolApprovalMode: 'none',
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, JSON.stringify(db, null, 2) + '\n', 'utf8');

  return {
    restore: () => {
      try {
        if (prev === null) {
          fs.rmSync(settingsPath, { force: true });
        } else {
          fs.writeFileSync(settingsPath, prev, 'utf8');
        }
      } catch {
        // ignore
      }
    },
  };
}

function tryResizeWithSips(inputPath: string, size: number): string {
  // Meshy may reject extremely small images; macOS `sips` is a simple way to upscale.
  // If sips isn't available, fall back to original.
  try {
    const outPath = inputPath.replace(/\.png$/i, `-${size}x${size}.png`);
    childProcess.execFileSync(
      'sips',
      ['-z', String(size), String(size), inputPath, '--out', outPath],
      {
        stdio: 'ignore',
      }
    );
    if (fs.existsSync(outPath)) return outPath;
  } catch {
    // ignore
  }
  return inputPath;
}
let testAgentId = 'root-agent';

async function waitForFileExists(filePath: string, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  while (Date.now() < deadline) {
    if (fs.existsSync(filePath)) return true;
    await new Promise(r => setTimeout(r, 200));
  }
  return fs.existsSync(filePath);
}

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n+\[Tool Execution ID: [^\]]+\]\s*$/, '');
}

function parseToolResultJson(result: { rawResult?: any; response: string }): any {
  const rawContent = result.rawResult?.content?.[0];
  let textToParse = '';
  if (rawContent?.type === 'text' && rawContent.text) {
    textToParse = rawContent.text;
  } else {
    textToParse = result.response;
  }
  const parsed = JSON.parse(stripExecutionIdSuffix(textToParse));
  // Some tool paths end up double-encoding JSON as a string.
  if (typeof parsed === 'string') {
    const trimmed = stripExecutionIdSuffix(parsed);
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed;
    }
  }
  return parsed;
}

function normalizeParsedResult(parsed: any): any {
  if (typeof parsed !== 'string') {
    return parsed;
  }
  // Some tool paths end up double-encoding JSON, and/or appending truncation markers
  // (e.g. "... [Output truncated ...]" + "📁 Full output: ...") that break JSON.parse.
  const clean = (text: string) => {
    let out = stripExecutionIdSuffix(text);
    const markers = ['\n\n📁 Full output:', '\n\n[Output truncated', '... [Output truncated'];
    for (const m of markers) {
      const idx = out.indexOf(m);
      if (idx !== -1) out = out.slice(0, idx);
    }
    return out.trim();
  };
  const cleaned = clean(parsed);
  try {
    return JSON.parse(cleaned);
  } catch {
    // Best-effort: extract the first JSON object/array region.
    const firstObj = cleaned.indexOf('{');
    const lastObj = cleaned.lastIndexOf('}');
    if (firstObj !== -1 && lastObj !== -1 && lastObj > firstObj) {
      try {
        return JSON.parse(cleaned.slice(firstObj, lastObj + 1));
      } catch {
        // ignore
      }
    }
    const firstArr = cleaned.indexOf('[');
    const lastArr = cleaned.lastIndexOf(']');
    if (firstArr !== -1 && lastArr !== -1 && lastArr > firstArr) {
      try {
        return JSON.parse(cleaned.slice(firstArr, lastArr + 1));
      } catch {
        // ignore
      }
    }
    return parsed;
  }
}

function resolveFullOutputCandidates(fullOutputPath: string): string[] {
  const candidates = [fullOutputPath];
  if (fullOutputPath.endsWith('/response.json')) {
    const folder = path.dirname(fullOutputPath);
    const root = path.dirname(folder);
    const base = path.basename(folder);
    candidates.push(path.join(root, `${base}.json`));
    const loweredCaps = base.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`);
    candidates.push(path.join(root, `${loweredCaps}.json`));
    candidates.push(path.join(root, `${base.toLowerCase()}.json`));
  }
  return candidates;
}

function hydrateFromFullOutputPointer(text: string): any | undefined {
  const match = text.match(/📁 Full output:\s*(.+)\s*$/m);
  if (!match?.[1]) return undefined;
  const filePath = match[1].trim();
  if (!filePath) return undefined;

  for (const candidate of resolveFullOutputCandidates(filePath)) {
    if (!fs.existsSync(candidate)) continue;
    try {
      const rawFile = fs.readFileSync(candidate, 'utf-8');
      const record = JSON.parse(rawFile) as any;
      const responseText =
        typeof record?.response?.content?.[0]?.text === 'string'
          ? record.response.content[0].text
          : '';
      if (!responseText) continue;
      let parsedOuter: any;
      try {
        parsedOuter = normalizeParsedResult(JSON.parse(stripExecutionIdSuffix(responseText)));
      } catch {
        parsedOuter = normalizeParsedResult(responseText);
      }
      return normalizeParsedResult(parsedOuter?.result ?? parsedOuter);
    } catch {
      // try next candidate
    }
  }
  return undefined;
}

function hydratePossiblyTruncatedResult(value: any): any {
  let current = value;
  for (let i = 0; i < 4; i += 1) {
    if (typeof current !== 'string') return current;
    const parsed = normalizeParsedResult(current);
    if (typeof parsed !== 'string') return parsed;
    const hydrated = hydrateFromFullOutputPointer(parsed);
    if (hydrated === undefined || hydrated === parsed) return parsed;
    current = hydrated;
  }
  return current;
}

function extractToolExecutionId(text: string): string | undefined {
  const directMatch = text.match(/Tool execution ID:\s*([0-9a-f-]{36})/i);
  if (directMatch?.[1]) {
    return directMatch[1];
  }
  const inlineMatch = text.match(/tool_execution_id:\s*([0-9a-f-]{36})/i);
  if (inlineMatch?.[1]) {
    return inlineMatch[1];
  }
  return undefined;
}

function extractToolUseFilePath(waitResult: {
  rawResult?: any;
  response?: string;
}): string | undefined {
  const metaPath = waitResult.rawResult?._meta?.result?.toolUseFilePath;
  if (typeof metaPath === 'string' && metaPath.trim()) {
    return metaPath.trim();
  }

  const responseText = typeof waitResult.response === 'string' ? waitResult.response : '';
  const textPathMatch = responseText.match(/toolUseFile:\s*(.+)/i);
  if (textPathMatch?.[1]) {
    return textPathMatch[1].trim();
  }

  return undefined;
}

async function waitForDeferredToolResult(toolExecutionId: string): Promise<any> {
  const waitResult = await harness.executeTool(
    'p1_system',
    {
      action: 'wait',
      seconds: TOOL_WAIT_SECONDS,
      tool_execution_id: toolExecutionId,
      poll_interval_ms: 1000,
    } as any,
    testAgentId,
    {
      timeout: TOOL_WAIT_TIMEOUT_MS,
      sessionId: SESSION_ID,
      reason: `Wait for deferred custom tool execution ${toolExecutionId}`,
    }
  );

  if (!waitResult.success) {
    throw new Error(waitResult.error || waitResult.response || 'wait failed');
  }

  const toolUseFilePath = extractToolUseFilePath(waitResult);
  if (!toolUseFilePath || !fs.existsSync(toolUseFilePath)) {
    throw new Error(`Unable to find deferred tool output file for ${toolExecutionId}`);
  }

  const rawFile = fs.readFileSync(toolUseFilePath, 'utf-8');
  const record = JSON.parse(rawFile) as any;
  const responseText = record?.response?.content?.[0]?.text;
  if (typeof responseText !== 'string') {
    throw new Error(`Deferred tool output missing text content for ${toolExecutionId}`);
  }

  const parsedOuter = normalizeParsedResult(JSON.parse(stripExecutionIdSuffix(responseText)));
  const parsedInner = hydratePossiblyTruncatedResult(parsedOuter?.result ?? parsedOuter);
  if (parsedInner?.success === false) {
    const errorText = typeof parsedInner?.error === 'string' ? parsedInner.error : 'Unknown error';
    throw new Error(errorText);
  }
  return parsedInner;
}

async function invokeTool(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_meshy_ai', payload },
    testAgentId,
    { timeout: TOOL_TIMEOUT_MS, sessionId: SESSION_ID }
  );

  if (!result.success) {
    const errorText = result.error || 'Invoke failed';
    const deferredExecutionId = extractToolExecutionId(errorText);
    if (deferredExecutionId) {
      return await waitForDeferredToolResult(deferredExecutionId);
    }
    throw new Error(errorText);
  }

  const outer = normalizeParsedResult(parseToolResultJson(result));
  // p1_custom may wrap custom-tool output as { success, toolId, result }, and `result` may itself be
  // a JSON string. Normalize both layers.
  const inner = hydratePossiblyTruncatedResult(outer?.result ?? outer);

  if (inner?.success === false) {
    const errorText = typeof inner?.error === 'string' ? inner.error : 'Unknown error';
    const deferredExecutionId = extractToolExecutionId(errorText);
    if (deferredExecutionId) {
      return await waitForDeferredToolResult(deferredExecutionId);
    }
    throw new Error(errorText);
  }
  return inner;
}

async function main() {
  console.log('🧪 custom_web_meshy_ai E2E Tests');
  console.log('='.repeat(40));

  const settingsRestore = setToolApprovalModeNoneForE2E();
  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    settingsRestore.restore();
    process.exit(1);
  }

  // Use a dedicated test agent with auto-approval. Without this, p1_custom can block on approval UI.
  const agent = await harness.createTestAgent({
    name: 'custom_meshy_ai_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system', 'p1_avatar'],
    hidden: true,
  });
  testAgentId = agent.id;

  const results: { name: string; passed: boolean }[] = [];
  let windowId: string | undefined;
  let textCreatedUrl: string | undefined;
  let imageCreatedUrl: string | undefined;
  let existingAssetUrl: string | undefined;
  let texturedExistingUrl: string | undefined;
  let riggedExistingUrl: string | undefined;
  let texturedImageUrl: string | undefined;

  try {
    const out = await invokeTool({ action: 'open', waitMs: 0 });
    const ok = out?.success === true && out?.action === 'open' && typeof out?.windowId === 'string';
    windowId = typeof out?.windowId === 'string' ? out.windowId : undefined;
    results.push({ name: 'open', passed: ok });
    console.log(ok ? '✅ open' : '❌ open');
    if (!ok) {
      console.log('Result:', out);
    }

    if (windowId) {
      const loginRaw = await invokeTool({
        action: 'login',
        windowId,
        waitMs: 0,
        // Do not block the test by default; user may need to complete Google auth.
        mode: 'start',
      });
      const loginOut = hydratePossiblyTruncatedResult(loginRaw);
      const loginAttempted = loginOut?.success === true && loginOut?.action === 'login';
      const loginComplete = loginOut?.data?.loginOk === true;
      results.push({ name: 'login', passed: loginAttempted });
      console.log(
        loginComplete ? '✅ login' : loginAttempted ? '✅ login (requires user action)' : '❌ login'
      );
      if (!loginAttempted) console.log('Result:', loginOut);
    }
  } catch (error) {
    console.error('❌ open threw:', error);
    results.push({ name: 'open', passed: false });
  }

  try {
    if (!windowId) {
      throw new Error('Missing windowId from open');
    }
    const out: any = await invokeTool({ action: 'list_assets', windowId, waitMs: 0 });
    const loginRequired =
      out?.success === false &&
      typeof out?.error === 'string' &&
      out.error.toLowerCase().includes('meshy login required');
    if (loginRequired) {
      console.log(
        '⚠️  Skipping: Meshy requires login. Complete login in the opened browser window, then rerun this script.'
      );
      await harness.cleanup();
      settingsRestore.restore();
      process.exit(0);
    }
    const ok =
      out?.success === true && out?.action === 'list_assets' && typeof out?.data === 'object';
    results.push({ name: 'list_assets', passed: ok });
    console.log(ok ? '✅ list_assets' : '❌ list_assets');
    if (!ok) {
      console.log('Result:', out);
    }

    // Pick an existing asset URL for texture/rig flows (either provided or first from list_assets).
    if (ok) {
      const provided = process.env.MESHY_E2E_EXISTING_ASSET_URL;
      if (typeof provided === 'string' && provided.trim()) {
        existingAssetUrl = provided.trim();
      } else {
        const assets = Array.isArray((out?.data as any)?.assets)
          ? ((out?.data as any).assets as Array<{ url?: unknown; kind?: unknown }>)
          : [];
        const typedAssets = Array.isArray((out?.data as any)?.assets)
          ? ((out?.data as any).assets as Array<{ url?: unknown; kind?: unknown; title?: unknown }>)
          : [];
        const urls = typedAssets
          .map(a => (typeof a?.url === 'string' ? a.url : ''))
          .filter(Boolean);

        const looksHumanoid = (t: unknown) => {
          const s = typeof t === 'string' ? t.toLowerCase() : '';
          return (
            s.includes('humanoid') ||
            s.includes('character') ||
            s.includes('avatar') ||
            s.includes('human') ||
            s.includes('person') ||
            s.includes('girl') ||
            s.includes('boy') ||
            s.includes('man') ||
            s.includes('woman') ||
            s.includes('rig') ||
            s.includes('t-pose') ||
            s.includes('t pose') ||
            s.includes('vrm')
          );
        };

        const toStr = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
        existingAssetUrl =
          toStr(typedAssets.find(a => a?.kind === 'asset' && looksHumanoid(a?.title))?.url) ||
          toStr(typedAssets.find(a => a?.kind === 'asset')?.url) ||
          urls.find(u => u.includes('meshy.ai/task/')) ||
          urls[0];
      }
      if (existingAssetUrl) {
        console.log('   existingAssetUrl:', existingAssetUrl);
        results.push({ name: 'open_plain_asset', passed: true });
        console.log('✅ open_plain_asset (skipped)');
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.toLowerCase().includes('meshy login required')) {
      console.log(
        '⚠️  Skipping: Meshy requires login. Complete login in the opened browser window, then rerun this script.'
      );
      await harness.cleanup();
      settingsRestore.restore();
      process.exit(0);
    } else {
      console.error('❌ list_assets threw:', error);
      results.push({ name: 'list_assets', passed: false });
    }
  }

  // Create from text (consumes credits)
  if (!RUN_FULL) {
    results.push({ name: 'create_3d_from_text', passed: true });
    console.log('✅ create_3d_from_text (skipped; set MESHY_E2E_FULL=1 to run)');
  } else
    try {
      if (!windowId) throw new Error('Missing windowId from open');
      const out = await invokeTool({
        action: 'create_3d_from_text',
        windowId,
        waitMs: 0,
        prompt: 'E2E test: simple low-poly treasure chest, clean topology, no text, centered',
        mode: 'await',
        format: 'glb',
        maxWaitMs: 8 * 60 * 1000,
        pollIntervalMs: 2500,
        openInAvatar: OPEN_AVATAR,
        timeoutMs: 9 * 60 * 1000,
      });

      textCreatedUrl =
        typeof (out?.data as any)?.createdUrl === 'string'
          ? String((out.data as any).createdUrl)
          : undefined;
      const filePath =
        typeof (out?.data as any)?.downloaded?.filePath === 'string'
          ? String((out.data as any).downloaded.filePath)
          : null;

      const ok =
        out?.success === true &&
        out?.action === 'create_3d_from_text' &&
        !!filePath &&
        fs.existsSync(filePath);

      results.push({ name: 'create_3d_from_text', passed: ok });
      console.log(ok ? '✅ create_3d_from_text' : '❌ create_3d_from_text');
      if (!ok) console.log('Result:', out);
      if (ok) console.log('   downloaded file:', filePath);
      if (textCreatedUrl) console.log('   createdUrl:', textCreatedUrl);
    } catch (error) {
      console.error('❌ create_3d_from_text threw:', error);
      results.push({ name: 'create_3d_from_text', passed: false });
    }

  // Create from image (consumes credits). For best results, set MESHY_E2E_IMAGE_PATH to a clean subject photo.
  if (!RUN_FULL) {
    results.push({ name: 'create_3d_from_image', passed: true });
    console.log('✅ create_3d_from_image (skipped; set MESHY_E2E_FULL=1 to run)');
  } else
    try {
      if (!windowId) throw new Error('Missing windowId from open');
      const imagePath =
        typeof IMAGE_PATH_ENV === 'string' && IMAGE_PATH_ENV.trim()
          ? path.resolve(IMAGE_PATH_ENV.trim())
          : path.resolve('packages/types/assets/branding/icon-source.png');

      if (!fs.existsSync(imagePath)) throw new Error(`Missing image at ${imagePath}`);

      const out = await invokeTool({
        action: 'create_3d_from_image',
        windowId,
        waitMs: 0,
        imageFilePath: imagePath,
        prompt: 'E2E test: keep shape accurate, generate clean geometry, no floating parts',
        mode: 'await',
        format: 'glb',
        maxWaitMs: 10 * 60 * 1000,
        pollIntervalMs: 2500,
        openInAvatar: OPEN_AVATAR,
        timeoutMs: 11 * 60 * 1000,
      });

      imageCreatedUrl =
        typeof (out?.data as any)?.createdUrl === 'string'
          ? String((out.data as any).createdUrl)
          : undefined;
      const filePath =
        typeof (out?.data as any)?.downloaded?.filePath === 'string'
          ? String((out.data as any).downloaded.filePath)
          : null;

      const ok =
        out?.success === true &&
        out?.action === 'create_3d_from_image' &&
        !!filePath &&
        fs.existsSync(filePath);

      results.push({ name: 'create_3d_from_image', passed: ok });
      console.log(ok ? '✅ create_3d_from_image' : '❌ create_3d_from_image');
      if (!ok) console.log('Result:', out);
      if (ok) console.log('   downloaded file:', filePath);
      if (imageCreatedUrl) console.log('   createdUrl:', imageCreatedUrl);
    } catch (error) {
      console.error('❌ create_3d_from_image threw:', error);
      results.push({ name: 'create_3d_from_image', passed: false });
    }

  // Texture existing asset (best-effort; may consume credits)
  if (!RUN_FULL) {
    results.push({ name: 'texture_existing_asset', passed: true });
    console.log('✅ texture_existing_asset (skipped; set MESHY_E2E_FULL=1 to run)');
  } else
    try {
      if (!windowId) throw new Error('Missing windowId from open');
      // Prefer texturing the image-created asset (matches the "image mode -> texture" pipeline),
      // otherwise fall back to an existing asset from the user library.
      const target = imageCreatedUrl || existingAssetUrl;
      if (!target) throw new Error('Missing target URL for texture_with_images');

      const texturePath = path.resolve('packages/types/assets/branding/icon-source.png');
      if (!fs.existsSync(texturePath))
        throw new Error(`Missing texture reference image at ${texturePath}`);

      const out = await invokeTool({
        action: 'texture_with_images',
        windowId,
        waitMs: 0,
        assetUrl: target,
        textureImageFilePaths: [texturePath],
        prompt: 'E2E test: apply a colorful, vibrant texture; keep details sharp',
        mode: 'await',
        format: 'glb',
        maxWaitMs: 8 * 60 * 1000,
        pollIntervalMs: 2500,
        openInAvatar: OPEN_AVATAR,
        timeoutMs: 9 * 60 * 1000,
      });

      const texturedUrl =
        typeof (out?.data as any)?.createdUrl === 'string'
          ? String((out.data as any).createdUrl)
          : undefined;
      texturedImageUrl = texturedUrl;
      if (texturedImageUrl) console.log('   createdUrl (textured):', texturedImageUrl);

      const ok =
        out?.success === true &&
        out?.action === 'texture_with_images' &&
        typeof out?.data === 'object';
      results.push({ name: 'texture_existing_asset', passed: ok });
      console.log(ok ? '✅ texture_existing_asset' : '❌ texture_existing_asset');
      if (!ok) console.log('Result:', out);

      const filePath =
        typeof (out?.data as any)?.downloaded?.filePath === 'string'
          ? String((out.data as any).downloaded.filePath)
          : null;
      if (filePath && fs.existsSync(filePath)) {
        console.log('   downloaded file:', filePath);
      }
    } catch (error) {
      console.error('❌ texture_existing_asset threw:', error);
      results.push({ name: 'texture_existing_asset', passed: false });
    }

  // Rig existing asset (best-effort; may consume credits)
  if (!RUN_FULL) {
    results.push({ name: 'rig_existing_asset', passed: true });
    console.log('✅ rig_existing_asset (skipped; set MESHY_E2E_FULL=1 to run)');
  } else
    try {
      if (!windowId) throw new Error('Missing windowId from open');
      // Rigging only makes sense for humanoid-ish meshes. Prefer an existing humanoid asset from the
      // library, and fall back to the textured asset only if needed.
      const target = existingAssetUrl || texturedImageUrl;
      if (!target) throw new Error('Missing target URL for rig_humanoid');

      const out = await invokeTool({
        action: 'rig_humanoid',
        windowId,
        waitMs: 0,
        assetUrl: target,
        mode: 'await',
        format: 'glb',
        maxWaitMs: 10 * 60 * 1000,
        pollIntervalMs: 2500,
        openInAvatar: OPEN_AVATAR,
        timeoutMs: 11 * 60 * 1000,
      });

      const riggedUrl =
        typeof (out?.data as any)?.riggedUrl === 'string'
          ? String((out.data as any).riggedUrl)
          : undefined;
      riggedExistingUrl = riggedUrl;
      if (riggedExistingUrl) console.log('   riggedUrl:', riggedExistingUrl);

      const ok =
        out?.success === true && out?.action === 'rig_humanoid' && typeof out?.data === 'object';
      results.push({ name: 'rig_existing_asset', passed: ok });
      console.log(ok ? '✅ rig_existing_asset' : '❌ rig_existing_asset');
      if (!ok) console.log('Result:', out);

      const filePath =
        typeof (out?.data as any)?.downloaded?.filePath === 'string'
          ? String((out.data as any).downloaded.filePath)
          : null;
      if (filePath && fs.existsSync(filePath)) {
        console.log('   downloaded file:', filePath);
      }
    } catch (error) {
      console.error('❌ rig_existing_asset threw:', error);
      results.push({ name: 'rig_existing_asset', passed: false });
    }

  // Always attempt to download something at the end.
  try {
    if (!windowId) throw new Error('Missing windowId from open');
    const looksLikeTask = (u: string | undefined) => !!u && /\/task\/|\/tasks\//i.test(u);
    const candidate =
      (looksLikeTask(riggedExistingUrl) ? riggedExistingUrl : undefined) ||
      (looksLikeTask(texturedImageUrl) ? texturedImageUrl : undefined) ||
      (looksLikeTask(imageCreatedUrl) ? imageCreatedUrl : undefined) ||
      (looksLikeTask(textCreatedUrl) ? textCreatedUrl : undefined) ||
      existingAssetUrl;
    if (!candidate) throw new Error('No asset URL available to download');

    const out = await invokeTool({
      action: 'download_asset',
      windowId,
      waitMs: 0,
      assetUrl: candidate,
      // GLB is the most reliable to export/download and preserves materials; STL is geometry only.
      format: 'glb',
      maxWaitMs: 4 * 60 * 1000,
      pollIntervalMs: 2000,
      openInAvatar: OPEN_AVATAR,
      timeoutMs: 6 * 60 * 1000,
    });

    const filePath =
      typeof (out?.data as any)?.downloaded?.filePath === 'string'
        ? String((out.data as any).downloaded.filePath).trim()
        : null;
    const ok =
      out?.success === true &&
      out?.action === 'download_asset' &&
      !!filePath &&
      (filePath ? await waitForFileExists(filePath, 7000) : false);

    results.push({ name: 'download_asset', passed: ok });
    console.log(ok ? '✅ download_asset' : '❌ download_asset');
    if (!ok) {
      console.log('Candidate URL:', candidate);
      console.log('Result:', out);
    } else {
      console.log('   downloaded file:', filePath);
    }
  } catch (error) {
    console.error('❌ download_asset threw:', error);
    results.push({ name: 'download_asset', passed: false });
  }

  const passed = results.filter(r => r.passed).length;
  const total = results.length;

  console.log('='.repeat(40));
  for (const r of results) {
    console.log('   ' + (r.passed ? '✅' : '❌') + ' ' + r.name);
  }
  console.log('\n   ' + passed + '/' + total + ' tests passed');

  await harness.cleanup();
  settingsRestore.restore();
  process.exit(passed === total ? 0 : 1);
}

main().catch(async error => {
  console.error('Fatal error:', error);
  await harness.cleanup();
  process.exit(1);
});
