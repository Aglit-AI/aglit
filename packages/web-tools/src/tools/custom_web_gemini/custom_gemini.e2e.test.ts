/**
 * E2E tests for custom_web_gemini (via p1_custom).
 *
 * Run with:
 *   npx tsx packages/web-tools/src/tools/custom_web_gemini/custom_web_gemini.e2e.test.ts
 */

import { TestHarness } from '@aglit-ai/testing';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const harness = new TestHarness();
const TOOL_TIMEOUT_MS = 60000;

const SESSION_ID = `custom-gemini-cdp-e2e-${Date.now().toString(36)}-${Math.random()
  .toString(16)
  .slice(2, 8)}`;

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
  const direct = stripExecutionIdSuffix(parsed);
  try {
    return JSON.parse(direct);
  } catch {
    const withoutTruncationNotice = direct.replace(
      /\n\.\.\. \[Output truncated[^\n]*\]\n\n📁 Full output:[^\n]*\s*$/,
      ''
    );
    if (withoutTruncationNotice !== direct) {
      try {
        return JSON.parse(withoutTruncationNotice);
      } catch {
        return withoutTruncationNotice;
      }
    }
    return direct;
  }
}

function unwrapNestedResult(parsed: any): any {
  const value = parsed && typeof parsed === 'object' ? ((parsed as any).result ?? parsed) : parsed;
  return normalizeParsedResult(typeof value === 'string' ? stripExecutionIdSuffix(value) : value);
}

function extractDeferredResultFilePath(text: string): string | undefined {
  if (typeof text !== 'string') return undefined;
  const match = text.match(/^Result file:\s*(.+)$/m);
  const filePath = match?.[1]?.trim();
  return filePath && filePath.length > 0 ? filePath : undefined;
}

async function waitForFile(path: string, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const stat = fs.statSync(path);
      if (stat.isFile() && stat.size > 0) return true;
    } catch {
      // ignore
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return false;
}

async function waitForToolUseResponseJson(path: string, timeoutMs: number): Promise<any> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const stat = fs.statSync(path);
      if (stat.isFile() && stat.size > 0) {
        const raw = fs.readFileSync(path, 'utf-8');
        const parsed = JSON.parse(raw);
        if (parsed?.response?.content) {
          return parsed;
        }
      }
    } catch {
      // ignore
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  return null;
}

function getDefaultUserDataPath(): string {
  // Matches TestHarness defaults (macOS dev).
  return path.join(process.env.HOME || '', 'Library', 'Application Support', 'Aglit AI (Dev)');
}

function listFilesRecursive(root: string, predicate: (absPath: string) => boolean): string[] {
  const out: string[] = [];
  const stack: string[] = [root];
  while (stack.length) {
    const current = stack.pop()!;
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const abs = path.join(current, ent.name);
      if (ent.isDirectory()) {
        stack.push(abs);
      } else if (ent.isFile()) {
        if (predicate(abs)) out.push(abs);
      }
    }
  }
  return out;
}

function extractFrameTimestamp(filePath: string): number {
  const base = path.basename(filePath);
  const match = base.match(/^frame-(\d+)-/);
  if (!match) return 0;
  const ts = Number(match[1]);
  return Number.isFinite(ts) ? ts : 0;
}

function escapeConcatPath(filePath: string): string {
  // ffmpeg concat demuxer: file '<path>'
  return filePath.replace(/'/g, "'\\''");
}

function buildSessionRoot(sessionId: string): string {
  return path.join(
    process.env.AGLIT_USER_DATA_PATH ?? getDefaultUserDataPath(),
    'agents',
    'root-agent',
    'sessions',
    sessionId
  );
}

function generateVideoFromBrowserFrames(sessionId: string): {
  videoPath: string;
  frameCount: number;
} {
  const sessionRoot = buildSessionRoot(sessionId);
  const browsersRoot = path.join(sessionRoot, 'browsers');
  const frames = listFilesRecursive(
    browsersRoot,
    abs => abs.endsWith('.png') && path.basename(abs).startsWith('frame-')
  ).sort((a, b) => extractFrameTimestamp(a) - extractFrameTimestamp(b));

  if (frames.length === 0) {
    throw new Error(`No browser frames found under ${browsersRoot}`);
  }

  const desktopOutDir = path.join(sessionRoot, 'desktop');
  fs.mkdirSync(desktopOutDir, { recursive: true });

  const concatFilePath = path.join(desktopOutDir, 'browser-frames.txt');
  const concatBody = frames.map(f => `file '${escapeConcatPath(f)}'`).join('\n') + '\n';
  fs.writeFileSync(concatFilePath, concatBody, 'utf-8');

  const videoPath = path.join(desktopOutDir, `browser-cdp-click-demo.mp4`);
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-r',
      '6',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      concatFilePath,
      '-pix_fmt',
      'yuv420p',
      '-vcodec',
      'libx264',
      videoPath,
    ],
    { stdio: 'ignore' }
  );

  const stat = fs.statSync(videoPath);
  if (!stat.isFile() || stat.size < 1024) {
    throw new Error(`Video output missing/too small at ${videoPath}`);
  }

  return { videoPath, frameCount: frames.length };
}

const CDP_DEMO_HTML = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>CDP Click Demo</title>
    <style>
      body { font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif; padding: 24px; }
      textarea { width: min(720px, 92vw); height: 140px; font-size: 16px; padding: 12px; }
      button { margin-top: 12px; padding: 10px 14px; font-size: 16px; }
      pre { margin-top: 14px; background: #111; color: #f8f8f2; padding: 10px; border-radius: 8px; width: min(720px, 92vw); overflow: auto; }
    </style>
  </head>
  <body>
    <h1>CDP Click Demo</h1>
    <p>E2E fixture page.</p>
    <textarea id="t" placeholder="Click here, then type and press Enter"></textarea>
    <br />
    <button id="b">Click Me</button>
    <pre id="out"></pre>
    <script>
      const out = document.getElementById('out');
      const t = document.getElementById('t');
      const b = document.getElementById('b');
      const render = () => {
        out.textContent = JSON.stringify({
          enter: document.body.dataset.enter || null,
          clicked: document.body.dataset.clicked || null,
          value: t.value
        }, null, 2);
      };
      t.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          document.body.dataset.enter = '1';
          render();
        }
      });
      b.addEventListener('click', () => {
        document.body.dataset.clicked = '1';
        render();
      });
      render();
    </script>
  </body>
</html>`;

function parseJsonLoosely(text: string): any {
  const stripped = stripExecutionIdSuffix(text).trim();
  try {
    return JSON.parse(stripped);
  } catch {
    return null;
  }
}

async function invokeTool(payload: Record<string, unknown>) {
  const result = await harness.executeCustomTool(
    'p1_custom',
    { action: 'invoke', x_aglit_tool_name: 'custom_web_gemini', payload },
    'root-agent',
    { timeout: TOOL_TIMEOUT_MS, sessionId: SESSION_ID }
  );

  if (!result.success) {
    const deferredPath =
      extractDeferredResultFilePath(result.response) ||
      (result.rawResult?._meta?.toolUseFilePath as string | undefined) ||
      (result.rawResult?._meta?.toolUseFilePath as string | undefined);

    if (deferredPath) {
      const toolUse = await waitForToolUseResponseJson(deferredPath, 60000);
      if (!toolUse) {
        throw new Error(`Invoke soft-timed-out and result file never appeared: ${deferredPath}`);
      }
      const text = toolUse?.response?.content?.[0]?.text;
      if (typeof text !== 'string') {
        throw new Error(
          `Invoke soft-timed-out but result file was missing response text: ${deferredPath}`
        );
      }

      const invokeOutput = JSON.parse(text);
      if (invokeOutput?.success !== true) {
        const err =
          typeof invokeOutput?.error === 'string'
            ? invokeOutput.error
            : typeof invokeOutput?.result === 'string'
              ? invokeOutput.result
              : 'Invoke failed (deferred)';
        throw new Error(err);
      }

      // When invoke succeeds, invokeOutput.result is the tool's JSON output (string or object).
      const inner = invokeOutput?.result;
      if (typeof inner === 'string') {
        return normalizeParsedResult(JSON.parse(stripExecutionIdSuffix(inner)));
      }
      return inner;
    }

    throw new Error(result.error || result.response || 'Invoke failed');
  }

  const parsed = normalizeParsedResult(parseToolResultJson(result));
  const parsedResult = unwrapNestedResult(parsed);
  if (parsedResult?.success === false) {
    const errorText =
      typeof parsedResult?.error === 'string' ? parsedResult.error : 'Unknown error';
    throw new Error(errorText);
  }
  return parsedResult;
}

async function main() {
  console.log('🧪 custom_web_gemini E2E Tests');
  console.log('='.repeat(40));

  // Don't hard-require the HTTP dev server here. Tool execution can run over SDK IPC (sdk-ipc.json)
  // even when localhost:49217 is down, so do a lightweight tool call as the health check.
  const health = await harness.executeTool('p1_desktop', { action: 'get_displays' }, 'root-agent', {
    timeout: 10000,
    sessionId: 'hidden',
    reason: 'E2E: desktop health check',
  });
  if (!health.success) {
    console.error(
      '❌ Tool backend not available (SDK IPC or HTTP). Start the desktop app/dev server.'
    );
    console.error('   ' + (health.error || health.response || 'Unknown error'));
    await harness.cleanup();
    process.exit(1);
  }

  const results: { name: string; passed: boolean }[] = [];

  if (process.env.AGLIT_E2E_RUN_OPEN === '1') {
    try {
      const result = await invokeTool({ action: 'open', waitMs: 0 });
      const ok =
        typeof result?.url === 'string' &&
        (result?.success === undefined || result?.success === true);
      results.push({ name: 'open', passed: ok });
      console.log(ok ? '✅ open' : '❌ open');
      if (!ok) {
        console.log('❌ open result:', result);
      }
    } catch (error) {
      console.error('❌ open threw:', error);
      results.push({ name: 'open', passed: false });
    }
  }

  try {
    // Pre-open a deterministic fixture page and compute click points outside the custom tool.
    // This keeps the custom tool itself fast (only click + type_text).
    const nav = await harness.executeTool(
      'p1_browser',
      { action: 'navigate', url: 'about:blank', browserType: 'chrome' },
      'root-agent',
      { timeout: 60000, sessionId: SESSION_ID, reason: 'E2E: open about:blank' }
    );
    const windowId = harness.extractWindowId(nav);
    if (!windowId) {
      throw new Error(
        `Failed to get windowId from p1_browser navigate: ${nav.error || nav.response}`
      );
    }

    const setup = await harness.executeTool(
      'p1_browser',
      {
        action: 'execute_javascript',
        windowId,
        timeout: 8000,
        code: `(() => {
          document.open();
          document.write(${JSON.stringify(CDP_DEMO_HTML)});
          document.close();

          const center = (el) => {
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + Math.min(20, r.height / 2)) };
          };

          const t = document.querySelector('#t');
          const b = document.querySelector('#b');
          if (!t || !b) return { ok: false, error: 'demo elements missing' };
          return { ok: true, textarea: center(t), button: center(b), title: document.title };
        })()`,
      },
      'root-agent',
      { timeout: 60000, sessionId: SESSION_ID, reason: 'E2E: install demo DOM + compute points' }
    );

    const setupMeta = setup.rawResult?._meta;
    const setupValue = setupMeta?.returnValue ?? setupMeta?.structuredResponse?.result ?? null;
    const setupFallback =
      typeof setup.response === 'string' ? parseJsonLoosely(setup.response) : null;
    const setupResult = setupValue ?? setupFallback?.result ?? setupFallback ?? null;

    if (!setupResult || setupResult.ok !== true) {
      throw new Error(`Failed to setup demo DOM: ${setup.error || setup.response || 'unknown'}`);
    }
    const points = setupResult;

    const result = await invokeTool({
      action: 'cdp_click_demo',
      windowId,
      waitMs: 0,
      demoSkipSetup: true,
      demoClickButton: false,
      points: {
        textarea: points.textarea,
        button: points.button,
      },
    });
    const ok =
      result?.success === true &&
      typeof result?.windowId === 'string' &&
      typeof result?.data?.points?.textarea?.x === 'number' &&
      typeof result?.data?.points?.textarea?.y === 'number' &&
      (result?.data?.points?.button == null ||
        (typeof result?.data?.points?.button?.x === 'number' &&
          typeof result?.data?.points?.button?.y === 'number'));
    results.push({ name: 'cdp_click_demo', passed: ok });
    console.log(ok ? '✅ cdp_click_demo' : '❌ cdp_click_demo');
    if (!ok) {
      console.log('❌ cdp_click_demo result:', result);
    }
  } catch (error) {
    console.error('❌ cdp_click_demo threw:', error);
    results.push({ name: 'cdp_click_demo', passed: false });
  }

  try {
    const { videoPath, frameCount } = generateVideoFromBrowserFrames(SESSION_ID);
    results.push({ name: 'video_generated', passed: true });
    console.log('✅ video_generated');
    console.log(`🎬 video: ${videoPath} (frames: ${frameCount})`);
  } catch (error) {
    console.error('❌ video_generated threw:', error);
    results.push({ name: 'video_generated', passed: false });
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
