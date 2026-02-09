/**
 * E2E tests for custom_meshy_ai (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_meshy_ai/custom_meshy_ai.e2e.test.ts
 *
 * Notes:
 * - This test is opt-in because it will open a browser window and requires the user to be
 *   logged in to Meshy in that browser profile/session.
 * - Enable with: MESHY_E2E=1
 *
 * Optional env:
 * - MESHY_E2E_LOGIN=1 to attempt JS-driven Meshy login (may still require user interaction / 2FA)
 * - MESHY_E2E_CREATE=1 to run create_3d_from_image (may consume credits)
 * - MESHY_E2E_OPEN_CREATED=1 to open createdUrl after create actions
 * - MESHY_E2E_TEXTURE=1 to run texture_with_images on the image-created asset (best-effort; may consume credits)
 * - MESHY_E2E_TEXTURE_EXISTING=1 to run texture_with_images against an existing asset URL (best-effort; may consume credits)
 * - MESHY_E2E_RIG=1 to run rig_humanoid against an existing asset URL (best-effort; may consume credits)
 * - MESHY_E2E_EXISTING_ASSET_URL=<url> base asset URL to use for existing-asset texture/rig flows (otherwise picks first asset from list_assets)
 * - MESHY_E2E_ASSET_URL=<url> to run download_asset against a known asset page
 */

import { TestHarness } from '@aglit-ai/testing';
import childProcess from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const harness = new TestHarness();
// Meshy flows are SPA-heavy and can be slow (navigation, login redirects, generation queues).
const TOOL_TIMEOUT_MS = 420000;

const MAX_WAIT_MS = (() => {
  const raw = process.env.MESHY_E2E_MAX_WAIT_MS;
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed >= 1000 ? Math.floor(parsed) : 240000;
})();

const POLL_MS = (() => {
  const raw = process.env.MESHY_E2E_POLL_MS;
  const parsed = raw ? Number(raw) : NaN;
  return Number.isFinite(parsed) && parsed >= 250 ? Math.floor(parsed) : 2000;
})();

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

  if (!process.env.MESHY_E2E) {
    console.log('⚠️  Skipping: set MESHY_E2E=1 to run (opens browser; requires login).');
    await harness.cleanup();
    process.exit(0);
  }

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

  try {
    const out = await invokeTool({ action: 'open', waitMs: 0 });
    const ok = out?.success === true && out?.action === 'open' && typeof out?.windowId === 'string';
    windowId = typeof out?.windowId === 'string' ? out.windowId : undefined;
    results.push({ name: 'open', passed: ok });
    console.log(ok ? '✅ open' : '❌ open');
    if (!ok) {
      console.log('Result:', out);
    }

    if (process.env.MESHY_E2E_LOGIN && windowId) {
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
    } else if (process.env.MESHY_E2E_LOGIN) {
      console.log('⚠️  login skipped (missing windowId)');
    }
  } catch (error) {
    console.error('❌ open threw:', error);
    results.push({ name: 'open', passed: false });
  }

  try {
    if (!windowId) {
      throw new Error('Missing windowId from open');
    }
    const out = await invokeTool({ action: 'list_assets', windowId, waitMs: 0 });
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
        const urls = assets.map(a => (typeof a?.url === 'string' ? a.url : '')).filter(Boolean);
        existingAssetUrl =
          assets.find(a => a?.kind === 'asset' && typeof a?.url === 'string')?.url ||
          urls.find(u => u.includes('meshy.ai/task/')) ||
          urls[0];
      }
      if (existingAssetUrl) {
        console.log('   existingAssetUrl:', existingAssetUrl);
        if (process.env.MESHY_E2E_OPEN_CREATED) {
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
    }
  } catch (error) {
    console.error('❌ list_assets threw:', error);
    results.push({ name: 'list_assets', passed: false });
  }

  // Text->3D flow (opt-in; likely consumes credits)
  if (process.env.MESHY_E2E_TEXT) {
    try {
      if (!windowId) {
        throw new Error('Missing windowId from open');
      }
      const out = await invokeTool({
        action: 'create_3d_from_text',
        windowId,
        waitMs: 0,
        prompt: 'E2E test: a simple toy robot figurine',
        // IMPORTANT: boolean false values are not forwarded to CLI args for custom tools.
        // Use waitForResult=true with a bounded maxWaitMs so the tool doesn't run forever.
        waitForResult: true,
        maxWaitMs: MAX_WAIT_MS,
        pollIntervalMs: POLL_MS,
        downloadResult: false,
      });
      if (typeof (out?.data as any)?.createdUrl === 'string') {
        textCreatedUrl = String((out.data as any).createdUrl);
        console.log('   createdUrl (text):', textCreatedUrl);
      }
      const ok =
        out?.success === true &&
        out?.action === 'create_3d_from_text' &&
        typeof out?.data === 'object' &&
        typeof (out?.data as any)?.submit?.clicked === 'boolean';
      results.push({ name: 'create_3d_from_text', passed: ok });
      console.log(ok ? '✅ create_3d_from_text' : '❌ create_3d_from_text');
      if (!ok) {
        console.log('Result:', out);
      }

      if (process.env.MESHY_E2E_OPEN_CREATED && textCreatedUrl) {
        const opened = await invokeTool({
          action: 'open_asset',
          windowId,
          assetUrl: textCreatedUrl,
          waitMs: 0,
        });
        const openOk = opened?.success === true && opened?.action === 'open_asset';
        results.push({ name: 'open_created_text_asset', passed: openOk });
        console.log(openOk ? '✅ open_created_text_asset' : '❌ open_created_text_asset');
        if (!openOk) console.log('Result:', opened);
      }
    } catch (error) {
      console.error('❌ create_3d_from_text threw:', error);
      results.push({ name: 'create_3d_from_text', passed: false });
    }
  } else {
    console.log('⚠️  create_3d_from_text skipped (set MESHY_E2E_TEXT=1 to run)');
  }

  // Create flow (opt-in; likely consumes credits)
  if (process.env.MESHY_E2E_CREATE) {
    const tmpPngPath = path.join(
      os.tmpdir(),
      `aglit-meshy-e2e-${Date.now()}-${Math.random().toString(16).slice(2)}.png`
    );
    // 1x1 PNG
    const pngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/aq0lqkAAAAASUVORK5CYII=';
    fs.writeFileSync(tmpPngPath, Buffer.from(pngBase64, 'base64'));
    const resizedPngPath = tryResizeWithSips(tmpPngPath, 512);

    try {
      if (!windowId) {
        throw new Error('Missing windowId from open');
      }
      const out = await invokeTool({
        action: 'create_3d_from_image',
        windowId,
        waitMs: 0,
        imageFilePath: resizedPngPath,
        prompt: 'E2E test: create 3d from image',
        waitForResult: true,
        maxWaitMs: MAX_WAIT_MS,
        pollIntervalMs: POLL_MS,
        downloadResult: false,
      });
      if (typeof (out?.data as any)?.createdUrl === 'string') {
        imageCreatedUrl = String((out.data as any).createdUrl);
        console.log('   createdUrl (image):', imageCreatedUrl);
      }

      const ok =
        out?.success === true &&
        out?.action === 'create_3d_from_image' &&
        typeof out?.data === 'object' &&
        (out?.data as any)?.upload?.found === true &&
        (out?.data as any)?.selectResult &&
        typeof (out?.data as any)?.submit?.clicked === 'boolean';

      results.push({ name: 'create_3d_from_image', passed: ok });
      console.log(ok ? '✅ create_3d_from_image' : '❌ create_3d_from_image');
      if (!ok) {
        console.log('Result:', out);
      }

      if (process.env.MESHY_E2E_OPEN_CREATED && imageCreatedUrl) {
        const opened = await invokeTool({
          action: 'open_asset',
          windowId,
          assetUrl: imageCreatedUrl,
          waitMs: 0,
        });
        const openOk = opened?.success === true && opened?.action === 'open_asset';
        results.push({ name: 'open_created_image_asset', passed: openOk });
        console.log(openOk ? '✅ open_created_image_asset' : '❌ open_created_image_asset');
        if (!openOk) console.log('Result:', opened);
      }
    } catch (error) {
      console.error('❌ create_3d_from_image threw:', error);
      results.push({ name: 'create_3d_from_image', passed: false });
    } finally {
      try {
        fs.rmSync(tmpPngPath, { force: true });
        if (resizedPngPath !== tmpPngPath) {
          fs.rmSync(resizedPngPath, { force: true });
        }
      } catch {
        // ignore
      }
    }
  } else {
    console.log('⚠️  create_3d_from_image skipped (set MESHY_E2E_CREATE=1 to run)');
  }

  // Texture flow (opt-in; best-effort; depends on Meshy UI and may consume credits)
  if (process.env.MESHY_E2E_TEXTURE) {
    try {
      if (!windowId) throw new Error('Missing windowId from open');
      if (!imageCreatedUrl)
        throw new Error('Missing imageCreatedUrl (run with MESHY_E2E_CREATE=1)');

      const tmpTexturePngPath = path.join(
        os.tmpdir(),
        `aglit-meshy-e2e-texture-${Date.now()}-${Math.random().toString(16).slice(2)}.png`
      );
      // Start with a valid PNG then upscale (Meshy may reject tiny images).
      const texturePngBase64 =
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/aq0lqkAAAAASUVORK5CYII=';
      fs.writeFileSync(tmpTexturePngPath, Buffer.from(texturePngBase64, 'base64'));
      const resizedTexturePath = tryResizeWithSips(tmpTexturePngPath, 512);

      try {
        const out = await invokeTool({
          action: 'texture_with_images',
          windowId,
          waitMs: 0,
          assetUrl: imageCreatedUrl,
          textureImageFilePaths: [resizedTexturePath],
          prompt: 'E2E test: make it colorful, vibrant, and well-lit',
          waitForResult: true,
          maxWaitMs: MAX_WAIT_MS,
          pollIntervalMs: POLL_MS,
          downloadResult: false,
        });

        const ok =
          out?.success === true &&
          out?.action === 'texture_with_images' &&
          typeof out?.data === 'object' &&
          typeof (out?.data as any)?.submit?.clicked === 'boolean';
        results.push({ name: 'texture_with_images', passed: ok });
        console.log(ok ? '✅ texture_with_images' : '❌ texture_with_images');
        if (!ok) console.log('Result:', out);
      } finally {
        try {
          fs.rmSync(tmpTexturePngPath, { force: true });
          if (resizedTexturePath !== tmpTexturePngPath) {
            fs.rmSync(resizedTexturePath, { force: true });
          }
        } catch {
          // ignore
        }
      }
    } catch (error) {
      console.error('❌ texture_with_images threw:', error);
      results.push({ name: 'texture_with_images', passed: false });
    }
  } else {
    console.log('⚠️  texture_with_images skipped (set MESHY_E2E_TEXTURE=1 to run)');
  }

  // Texture an existing asset (opt-in; best-effort; may consume credits)
  if (process.env.MESHY_E2E_TEXTURE_EXISTING) {
    try {
      if (!windowId) throw new Error('Missing windowId from open');
      if (!existingAssetUrl) throw new Error('Missing existingAssetUrl (list_assets must succeed)');

      // Use a real, colorful PNG from the repo as a texture/style reference.
      const texturePath = path.resolve('packages/types/assets/branding/icon-source.png');
      if (!fs.existsSync(texturePath)) {
        throw new Error(`Missing texture reference image at ${texturePath}`);
      }

      const out = await invokeTool({
        action: 'texture_with_images',
        windowId,
        waitMs: 0,
        assetUrl: existingAssetUrl,
        textureImageFilePaths: [texturePath],
        prompt: 'E2E test: apply a colorful, vibrant texture; keep details sharp',
        // For test purposes, we just need the createdUrl so we can open the textured asset;
        // waiting for export/download links can take a long time or never appear.
        waitForResult: false,
        downloadResult: false,
      });

      const texturedUrl =
        typeof (out?.data as any)?.createdUrl === 'string'
          ? String((out.data as any).createdUrl)
          : undefined;
      if (texturedUrl) console.log('   createdUrl (texture existing):', texturedUrl);

      const ok =
        out?.success === true &&
        out?.action === 'texture_with_images' &&
        typeof out?.data === 'object' &&
        typeof (out?.data as any)?.submit?.clicked === 'boolean';
      results.push({ name: 'texture_existing_asset', passed: ok });
      console.log(ok ? '✅ texture_existing_asset' : '❌ texture_existing_asset');
      if (!ok) console.log('Result:', out);

      if (process.env.MESHY_E2E_OPEN_CREATED && texturedUrl) {
        const opened = await invokeTool({
          action: 'open_asset',
          windowId,
          assetUrl: texturedUrl,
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
  } else {
    console.log('⚠️  texture_existing_asset skipped (set MESHY_E2E_TEXTURE_EXISTING=1 to run)');
  }

  // Rig an existing asset (opt-in; best-effort; may consume credits)
  if (process.env.MESHY_E2E_RIG) {
    try {
      if (!windowId) throw new Error('Missing windowId from open');
      if (!existingAssetUrl) throw new Error('Missing existingAssetUrl (list_assets must succeed)');

      const out = await invokeTool({
        action: 'rig_humanoid',
        windowId,
        waitMs: 0,
        assetUrl: existingAssetUrl,
        // For test purposes, we just need riggedUrl so we can open the rigged asset.
        waitForResult: false,
      });

      const riggedUrl =
        typeof (out?.data as any)?.riggedUrl === 'string'
          ? String((out.data as any).riggedUrl)
          : undefined;
      if (riggedUrl) console.log('   riggedUrl:', riggedUrl);

      const ok =
        out?.success === true && out?.action === 'rig_humanoid' && typeof out?.data === 'object';
      results.push({ name: 'rig_existing_asset', passed: ok });
      console.log(ok ? '✅ rig_existing_asset' : '❌ rig_existing_asset');
      if (!ok) console.log('Result:', out);

      if (process.env.MESHY_E2E_OPEN_CREATED && riggedUrl) {
        const opened = await invokeTool({
          action: 'open_asset',
          windowId,
          assetUrl: riggedUrl,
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
  } else {
    console.log('⚠️  rig_existing_asset skipped (set MESHY_E2E_RIG=1 to run)');
  }

  // Download flow (opt-in; depends on providing a stable asset URL)
  if (process.env.MESHY_E2E_ASSET_URL) {
    try {
      if (!windowId) {
        throw new Error('Missing windowId from open');
      }
      const out = await invokeTool({
        action: 'download_asset',
        windowId,
        waitMs: 0,
        assetUrl: process.env.MESHY_E2E_ASSET_URL,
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
        console.log('Result:', out);
      }
    } catch (error) {
      console.error('❌ download_asset threw:', error);
      results.push({ name: 'download_asset', passed: false });
    }
  } else {
    console.log('⚠️  download_asset skipped (set MESHY_E2E_ASSET_URL to run)');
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
