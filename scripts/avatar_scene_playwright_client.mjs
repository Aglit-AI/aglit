import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

function parseArgs(argv) {
  const args = {
    url: null,
    iterations: 3,
    pauseMs: 250,
    headless: true,
    screenshotDir: 'artifacts/avatar-test',
    videoDir: 'artifacts/avatar-test/video',
    actionsFile: null,
    actionsJson: null,
    click: null,
    clickSelector: null,
  };

  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--url' && next) {
      args.url = next;
      i++;
    } else if (arg === '--iterations' && next) {
      args.iterations = parseInt(next, 10);
      i++;
    } else if (arg === '--pause-ms' && next) {
      args.pauseMs = parseInt(next, 10);
      i++;
    } else if (arg === '--headless' && next) {
      args.headless = next !== '0' && next !== 'false';
      i++;
    } else if (arg === '--screenshot-dir' && next) {
      args.screenshotDir = next;
      i++;
    } else if (arg === '--video-dir' && next) {
      args.videoDir = next;
      i++;
    } else if (arg === '--actions-file' && next) {
      args.actionsFile = next;
      i++;
    } else if (arg === '--actions-json' && next) {
      args.actionsJson = next;
      i++;
    } else if (arg === '--click' && next) {
      const parts = next.split(',').map(v => parseFloat(v.trim()));
      if (parts.length === 2 && parts.every(v => Number.isFinite(v))) {
        args.click = { x: parts[0], y: parts[1] };
      }
      i++;
    } else if (arg === '--click-selector' && next) {
      args.clickSelector = next;
      i++;
    }
  }

  if (!args.url) {
    throw new Error('--url is required');
  }

  return args;
}

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const buttonNameToKey = {
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  enter: 'Enter',
  space: 'Space',
  a: 'KeyA',
  b: 'KeyB',
  c: 'KeyC',
  d: 'KeyD',
  e: 'KeyE',
  f: 'KeyF',
  s: 'KeyS',
  v: 'KeyV',
  w: 'KeyW',
};

async function getCanvasHandle(page) {
  const handle = await page.evaluateHandle(() => {
    let best = null;
    let bestArea = 0;
    for (const canvas of document.querySelectorAll('canvas')) {
      const area =
        (canvas.width || canvas.clientWidth || 0) * (canvas.height || canvas.clientHeight || 0);
      if (area > bestArea) {
        bestArea = area;
        best = canvas;
      }
    }
    return best;
  });
  return handle.asElement();
}

async function captureScreenshot(page, canvas, outPath) {
  if (!canvas) {
    await page.screenshot({ path: outPath, type: 'png', fullPage: false });
    return;
  }

  try {
    await canvas.screenshot({ path: outPath, type: 'png' });
  } catch {
    const bbox = await canvas.boundingBox();
    if (bbox) {
      await page.screenshot({ path: outPath, type: 'png', clip: bbox });
    } else {
      await page.screenshot({ path: outPath, type: 'png', fullPage: false });
    }
  }
}

class ConsoleErrorTracker {
  constructor() {
    this._seen = new Set();
    this._errors = [];
    this._ignoredPatterns = [
      /blocked by CORS policy/i,
      /Failed to load resource: net::ERR_FAILED/i,
    ];
    this._pendingResourceFailure = null;
  }

  ingest(err) {
    if (this.shouldIgnore(err)) return;

    // Cloudflare RUM CORS noise usually emits a paired ERR_FAILED line.
    // Ignore the immediate follow-up resource failure to avoid false negatives.
    if (/Failed to load resource: net::ERR_FAILED/i.test(err.text || '')) {
      const now = Date.now();
      if (this._pendingResourceFailure && now - this._pendingResourceFailure < 1200) {
        this._pendingResourceFailure = null;
        return;
      }
    }

    if (/cloudflareinsights\.com\/cdn-cgi\/rum/i.test(err.text || '')) {
      this._pendingResourceFailure = Date.now();
      return;
    }

    const key = JSON.stringify(err);
    if (this._seen.has(key)) return;
    this._seen.add(key);
    this._errors.push(err);
  }

  shouldIgnore(err) {
    const text = String(err?.text ?? '');
    return this._ignoredPatterns.some(pattern => pattern.test(text));
  }

  drain() {
    const next = [...this._errors];
    this._errors = [];
    return next;
  }
}

async function doChoreography(page, canvas, steps) {
  for (const step of steps) {
    const buttons = new Set(step.buttons || []);

    for (const button of buttons) {
      if (button === 'left_mouse_button' || button === 'right_mouse_button') {
        const bbox = canvas ? await canvas.boundingBox() : null;
        if (!bbox) continue;
        const x = typeof step.mouse_x === 'number' ? step.mouse_x : bbox.width / 2;
        const y = typeof step.mouse_y === 'number' ? step.mouse_y : bbox.height / 2;
        await page.mouse.move(bbox.x + x, bbox.y + y);
        await page.mouse.down({ button: button === 'left_mouse_button' ? 'left' : 'right' });
      } else if (buttonNameToKey[button]) {
        await page.keyboard.down(buttonNameToKey[button]);
      }
    }

    const frames = step.frames || 1;
    for (let i = 0; i < frames; i++) {
      await page.evaluate(async () => {
        if (typeof window.advanceTime === 'function') {
          await window.advanceTime(1000 / 60);
          return;
        }
        await new Promise(resolve => window.requestAnimationFrame(() => resolve(undefined)));
      });
    }

    for (const button of buttons) {
      if (button === 'left_mouse_button' || button === 'right_mouse_button') {
        await page.mouse.up({ button: button === 'left_mouse_button' ? 'left' : 'right' });
      } else if (buttonNameToKey[button]) {
        await page.keyboard.up(buttonNameToKey[button]);
      }
    }
  }
}

function resolveSteps(args) {
  if (args.actionsFile) {
    const raw = fs.readFileSync(args.actionsFile, 'utf-8');
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.steps)) return parsed.steps;
  } else if (args.actionsJson) {
    const parsed = JSON.parse(args.actionsJson);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.steps)) return parsed.steps;
  } else if (args.click) {
    return [
      {
        buttons: ['left_mouse_button'],
        frames: 2,
        mouse_x: args.click.x,
        mouse_y: args.click.y,
      },
    ];
  }
  throw new Error('Actions are required. Use --actions-file, --actions-json, or --click.');
}

async function main() {
  const args = parseArgs(process.argv);
  ensureDir(args.screenshotDir);
  ensureDir(args.videoDir);

  const browser = await chromium.launch({
    headless: args.headless,
    args: ['--use-gl=angle', '--use-angle=swiftshader'],
  });
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    recordVideo: { dir: args.videoDir, size: { width: 1280, height: 720 } },
  });
  const page = await context.newPage();
  const consoleErrors = new ConsoleErrorTracker();

  page.on('console', msg => {
    if (msg.type() !== 'error') return;
    consoleErrors.ingest({ type: 'console.error', text: msg.text() });
  });
  page.on('pageerror', err => {
    consoleErrors.ingest({ type: 'pageerror', text: String(err) });
  });

  await page.goto(args.url, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(700);
  await page.waitForFunction(() => typeof window.render_game_to_text === 'function', {
    timeout: 25_000,
  });
  await page.waitForFunction(
    () => {
      if (typeof window.render_game_to_text !== 'function') return false;
      try {
        const parsed = JSON.parse(window.render_game_to_text());
        return Boolean(parsed?.loaded);
      } catch {
        return false;
      }
    },
    { timeout: 25_000 }
  );
  await page.waitForTimeout(400);

  if (args.clickSelector) {
    try {
      await page.click(args.clickSelector, { timeout: 6000 });
      await page.waitForTimeout(250);
    } catch (err) {
      console.warn(`Failed to click selector ${args.clickSelector}:`, err);
    }
  }

  const steps = resolveSteps(args);
  let canvas = await getCanvasHandle(page);
  if (!canvas) {
    await page.waitForFunction(() => document.querySelectorAll('canvas').length > 0, {
      timeout: 10_000,
    });
    canvas = await getCanvasHandle(page);
  }

  for (let i = 0; i < args.iterations; i++) {
    if (!canvas) canvas = await getCanvasHandle(page);
    await doChoreography(page, canvas, steps);
    await sleep(args.pauseMs);

    const shotPath = path.join(args.screenshotDir, `shot-${i}.png`);
    await captureScreenshot(page, canvas, shotPath);

    const text = await page.evaluate(() => {
      if (typeof window.render_game_to_text === 'function') {
        return window.render_game_to_text();
      }
      return null;
    });
    if (text) {
      fs.writeFileSync(path.join(args.screenshotDir, `state-${i}.json`), text);
    }

    const freshErrors = consoleErrors.drain();
    if (freshErrors.length) {
      fs.writeFileSync(
        path.join(args.screenshotDir, `errors-${i}.json`),
        JSON.stringify(freshErrors, null, 2)
      );
      break;
    }
  }

  const video = page.video();
  await page.close();
  await context.close();
  await browser.close();

  let videoPath = null;
  if (video) {
    videoPath = await video.path();
    const ext = path.extname(videoPath) || '.webm';
    const stableVideoPath = path.join(args.screenshotDir, `avatar-test-run${ext}`);
    fs.copyFileSync(videoPath, stableVideoPath);
    fs.writeFileSync(path.join(args.screenshotDir, 'video-path.txt'), `${stableVideoPath}\n`);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
