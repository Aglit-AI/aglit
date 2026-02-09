/**
 * E2E tests for custom_meshy_ai (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_meshy_ai/custom_meshy_ai.e2e.test.ts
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
import path from 'node:path';

const harness = new TestHarness();
// Meshy flows are SPA-heavy and can be slow (navigation, login redirects, generation queues).
const TOOL_TIMEOUT_MS = 420000;

const MAX_WAIT_MS = 240000;
const POLL_MS = 2000;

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

function stripExecutionIdSuffix(text: string): string {
  return text.replace(/\n\n\[Tool Execution ID: [^\]]+\]$/, '');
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
  try {
    return JSON.parse(parsed);
  } catch {
    return parsed;
  }
}

async function invokeTool(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_meshy_ai', payload },
    testAgentId,
    { timeout: TOOL_TIMEOUT_MS }
  );

  if (!result.success) {
    throw new Error(result.error || 'Invoke failed');
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  if (parsed?.success === false) {
    const errorText = typeof parsed?.error === 'string' ? parsed.error : 'Unknown error';
    throw new Error(errorText);
  }
  // p1_custom returns { success, toolId, result } for custom tools.
  return parsed?.result ?? parsed;
}

async function main() {
  console.log('🧪 custom_meshy_ai E2E Tests');
  console.log('='.repeat(40));

  const available = await harness.ensureServerAvailable();
  if (!available) {
    console.error('❌ Server not available. Start with "pnpm run dev".');
    await harness.cleanup();
    process.exit(1);
  }

  // Use a dedicated test agent with auto-approval. Without this, p1_custom can block on approval UI.
  const agent = await harness.createTestAgent({
    name: 'custom_meshy_ai_e2e',
    toolIds: ['p1_custom', 'p1_browser', 'p1_desktop', 'p1_file', 'p1_system'],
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
      const loginOut = await invokeTool({
        action: 'login',
        windowId,
        waitMs: 0,
        // Do not block the test by default; user may need to complete Google auth.
        waitForResult: false,
      });
      const loginOk = loginOut?.success === true && loginOut?.action === 'login';
      results.push({ name: 'login', passed: loginOk });
      console.log(loginOk ? '✅ login (attempted)' : '❌ login');
      if (!loginOk) console.log('Result:', loginOut);
    }
  } catch (error) {
    console.error('❌ open threw:', error);
    results.push({ name: 'open', passed: false });
  }

  try {
    if (!windowId) {
      throw new Error('Missing windowId from open');
    }
    let out: any;
    try {
      out = await invokeTool({ action: 'list_assets', windowId, waitMs: 0 });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('meshy login required')) {
        console.log(
          '⚠️  Skipping: Meshy requires login. Complete login in the opened browser window, then rerun this script.'
        );
        await harness.cleanup();
        process.exit(0);
      }
      throw err;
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

        existingAssetUrl =
          typedAssets.find(
            a => a?.kind === 'asset' && looksHumanoid(a?.title) && typeof a?.url === 'string'
          )?.url ||
          typedAssets.find(a => a?.kind === 'asset' && typeof a?.url === 'string')?.url ||
          urls.find(u => u.includes('meshy.ai/task/')) ||
          urls[0];
      }
      if (existingAssetUrl) {
        console.log('   existingAssetUrl:', existingAssetUrl);
        const opened = await invokeTool({
          action: 'open_asset',
          windowId,
          assetUrl: existingAssetUrl,
          waitMs: 0,
        });
        const openOk = opened?.success === true && opened?.action === 'open_asset';
        results.push({ name: 'open_plain_asset', passed: openOk });
        console.log(openOk ? '✅ open_plain_asset' : '❌ open_plain_asset');
        if (!openOk) console.log('Result:', opened);
      }
    }
  } catch (error) {
    console.error('❌ list_assets threw:', error);
    results.push({ name: 'list_assets', passed: false });
  }

  // Texture existing asset (best-effort; may consume credits)
  try {
    if (!windowId) throw new Error('Missing windowId from open');
    if (!existingAssetUrl) throw new Error('Missing existingAssetUrl (list_assets must succeed)');

    const texturePath = path.resolve('packages/types/assets/branding/icon-source.png');
    if (!fs.existsSync(texturePath))
      throw new Error(`Missing texture reference image at ${texturePath}`);

    const out = await invokeTool({
      action: 'texture_with_images',
      windowId,
      waitMs: 0,
      assetUrl: existingAssetUrl,
      textureImageFilePaths: [texturePath],
      prompt: 'E2E test: apply a colorful, vibrant texture; keep details sharp',
      waitForResult: false,
      downloadResult: false,
    });

    const texturedUrl =
      typeof (out?.data as any)?.createdUrl === 'string'
        ? String((out.data as any).createdUrl)
        : undefined;
    texturedExistingUrl = texturedUrl;
    if (texturedExistingUrl) console.log('   createdUrl (textured):', texturedExistingUrl);

    const ok =
      out?.success === true &&
      out?.action === 'texture_with_images' &&
      typeof out?.data === 'object' &&
      typeof (out?.data as any)?.submit?.clicked === 'boolean';
    results.push({ name: 'texture_existing_asset', passed: ok });
    console.log(ok ? '✅ texture_existing_asset' : '❌ texture_existing_asset');
    if (!ok) console.log('Result:', out);

    if (texturedExistingUrl) {
      const opened = await invokeTool({
        action: 'open_asset',
        windowId,
        assetUrl: texturedExistingUrl,
        waitMs: 0,
      });
      const openOk = opened?.success === true && opened?.action === 'open_asset';
      results.push({ name: 'open_textured_asset', passed: openOk });
      console.log(openOk ? '✅ open_textured_asset' : '❌ open_textured_asset');
      if (!openOk) console.log('Result:', opened);
    }
  } catch (error) {
    console.error('❌ texture_existing_asset threw:', error);
    results.push({ name: 'texture_existing_asset', passed: false });
  }

  // Rig existing asset (best-effort; may consume credits)
  try {
    if (!windowId) throw new Error('Missing windowId from open');
    if (!existingAssetUrl) throw new Error('Missing existingAssetUrl (list_assets must succeed)');

    const out = await invokeTool({
      action: 'rig_humanoid',
      windowId,
      waitMs: 0,
      assetUrl: existingAssetUrl,
      waitForResult: false,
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

    if (riggedExistingUrl) {
      const opened = await invokeTool({
        action: 'open_asset',
        windowId,
        assetUrl: riggedExistingUrl,
        waitMs: 0,
      });
      const openOk = opened?.success === true && opened?.action === 'open_asset';
      results.push({ name: 'open_rigged_asset', passed: openOk });
      console.log(openOk ? '✅ open_rigged_asset' : '❌ open_rigged_asset');
      if (!openOk) console.log('Result:', opened);
    }
  } catch (error) {
    console.error('❌ rig_existing_asset threw:', error);
    results.push({ name: 'rig_existing_asset', passed: false });
  }

  // Always attempt to download something at the end.
  try {
    if (!windowId) throw new Error('Missing windowId from open');
    const candidate = riggedExistingUrl || texturedExistingUrl || existingAssetUrl;
    if (!candidate) throw new Error('No asset URL available to download');

    const out = await invokeTool({
      action: 'download_asset',
      windowId,
      waitMs: 0,
      assetUrl: candidate,
      format: 'any',
    });

    const filePath =
      typeof (out?.data as any)?.downloaded?.filePath === 'string'
        ? (out.data as any).downloaded.filePath
        : null;
    const ok =
      out?.success === true &&
      out?.action === 'download_asset' &&
      !!filePath &&
      fs.existsSync(filePath);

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
  process.exit(passed === total ? 0 : 1);
}

main().catch(async error => {
  console.error('Fatal error:', error);
  await harness.cleanup();
  process.exit(1);
});
