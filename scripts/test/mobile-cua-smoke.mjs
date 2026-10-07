#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  CuaMcpClient,
  findElementIndexByText,
  getContentText,
  getFirstImageContent,
} from './cua-mcp-client.mjs';

const DEFAULT_SCREENSHOT_DIR = path.join(os.tmpdir(), 'aglit-qa', 'mobile-cua-smoke', `${Date.now()}-${process.pid}`);

function parseArgs(argv) {
  const options = {
    app: 'Simulator',
    screenshotDir: DEFAULT_SCREENSHOT_DIR,
    timeoutMs: Number(process.env.CUA_SMOKE_TIMEOUT_MS ?? 12000),
    waitAfterClickMs: 1200,
    raiseSimulator: false,
    expect: [],
    postExpect: [],
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      index += 1;
      if (index >= argv.length) {
        throw new Error(`Missing value for ${arg}`);
      }
      return argv[index];
    };
    if (arg === '--app') {
      options.app = next();
    } else if (arg === '--simulator-udid') {
      options.simulatorUdid = next();
    } else if (arg === '--simulator-name') {
      options.simulatorName = next();
    } else if (arg === '--expect') {
      options.expect.push(next());
    } else if (arg === '--click') {
      options.click = next();
    } else if (arg === '--raise-simulator') {
      options.raiseSimulator = true;
    } else if (arg === '--post-expect') {
      options.postExpect.push(next());
    } else if (arg === '--screenshot-dir') {
      options.screenshotDir = next();
    } else if (arg === '--timeout-ms') {
      options.timeoutMs = Number(next());
    } else if (arg === '--wait-after-click-ms') {
      options.waitAfterClickMs = Number(next());
    } else if (arg === '--help') {
      options.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

function printHelp() {
  console.log(`Usage:
  node scripts/test/mobile-cua-smoke.mjs [options]

Options:
  --simulator-udid <udid>       Resolve a specific booted simulator window for optional raising.
  --simulator-name <name>       Resolve a specific simulator window by name for optional raising.
  --expect <text>               Require text in the initial CUA accessibility tree. Repeatable.
  --click <text>                Click the first accessibility element whose line contains text.
  --raise-simulator             Opt in to raising the target Simulator window before CUA state.
  --post-expect <text>          Require text after the click. Repeatable.
  --screenshot-dir <path>       Directory for CUA screenshots.
  --timeout-ms <ms>             Hard timeout for the whole smoke run. Default: 12000.
  --wait-after-click-ms <ms>    Delay before reading state after click. Default: 1200.
`);
}

function resolveBootedSimulatorName(udid) {
  const raw = execFileSync('xcrun', ['simctl', 'list', 'devices', 'booted', '--json'], {
    encoding: 'utf8',
  });
  const parsed = JSON.parse(raw);
  for (const devices of Object.values(parsed.devices ?? {})) {
    for (const device of devices) {
      if (device.udid === udid) {
        return device.name;
      }
    }
  }
  throw new Error(`Simulator ${udid} is not booted`);
}

function raiseSimulatorWindow(name) {
  const script = `
tell application "Simulator" to activate
tell application "System Events"
  tell process "Simulator"
    set frontmost to true
    repeat with candidateWindow in windows
      if name of candidateWindow contains ${JSON.stringify(name)} then
        perform action "AXRaise" of candidateWindow
        return name of candidateWindow
      end if
    end repeat
  end tell
end tell
return ""
`;
  const raised = execFileSync('osascript', ['-e', script], { encoding: 'utf8' }).trim();
  if (!raised) {
    throw new Error(`Could not find Simulator window containing "${name}"`);
  }
  return raised;
}

function ensureIncludes(stateText, expectedTexts, phase) {
  const missing = expectedTexts.filter(text => !stateText.toLowerCase().includes(text.toLowerCase()));
  if (missing.length > 0) {
    throw new Error(`${phase} state missing expected text: ${missing.join(', ')}`);
  }
}

function writeScreenshot(result, screenshotDir, label) {
  const image = getFirstImageContent(result);
  if (!image?.data) {
    return null;
  }
  fs.mkdirSync(screenshotDir, { recursive: true });
  const mimeType = typeof image.mimeType === 'string' ? image.mimeType : 'image/jpeg';
  const extension = mimeType.includes('png') ? 'png' : 'jpg';
  const outputPath = path.join(screenshotDir, `${label}.${extension}`);
  fs.writeFileSync(outputPath, Buffer.from(image.data, 'base64'));
  return outputPath;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
    throw new Error('--timeout-ms must be a positive number');
  }

  const client = new CuaMcpClient();
  const hardTimeout = setTimeout(() => {
    client.killChildProcessTree();
    console.error(
      JSON.stringify(
        {
          ok: false,
          error: `CUA smoke timed out after ${options.timeoutMs}ms`,
        },
        null,
        2
      )
    );
    process.exit(1);
  }, options.timeoutMs);

  let raisedWindow = null;
  try {
    const simulatorName =
      options.simulatorName ??
      (options.simulatorUdid ? resolveBootedSimulatorName(options.simulatorUdid) : null);
    if (simulatorName && options.raiseSimulator) {
      raisedWindow = raiseSimulatorWindow(simulatorName);
    }

    await client.start();
    const initialState = await client.getAppState(options.app);
    const initialText = getContentText(initialState);
    ensureIncludes(initialText, options.expect, 'Initial');
    const initialScreenshotPath = writeScreenshot(
      initialState,
      options.screenshotDir,
      'initial-cua-state'
    );

    let clickedElementIndex = null;
    let postScreenshotPath = null;
    let postText = null;
    if (options.click) {
      clickedElementIndex = findElementIndexByText(initialText, options.click);
      if (!clickedElementIndex) {
        throw new Error(`Could not find click target containing "${options.click}"`);
      }
      await client.click(options.app, { element_index: clickedElementIndex });
      await new Promise(resolve => setTimeout(resolve, options.waitAfterClickMs));
      const postState = await client.getAppState(options.app);
      postText = getContentText(postState);
      ensureIncludes(postText, options.postExpect, 'Post-click');
      postScreenshotPath = writeScreenshot(postState, options.screenshotDir, 'post-click-cua-state');
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          app: options.app,
          raisedWindow,
          initialScreenshotPath,
          clicked: options.click
            ? {
                text: options.click,
                elementIndex: clickedElementIndex,
              }
            : null,
          postScreenshotPath,
          initialTextPreview: initialText.slice(0, 1200),
          postTextPreview: postText ? postText.slice(0, 1200) : null,
        },
        null,
        2
      )
    );
  } finally {
    clearTimeout(hardTimeout);
    await client.close();
  }
}

main().catch(error => {
  console.error(JSON.stringify({ ok: false, error: error.message }, null, 2));
  process.exit(1);
});
