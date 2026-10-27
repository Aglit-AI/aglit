import {focusNativeChromeTab} from './native-chrome-focus';
import { CodexComputerService } from '../codex-computer-service';
import { execFile } from 'child_process';
import { promisify } from 'util';

const runFile = promisify(execFile);

/** Exact-tab focus is absent from Agle's installed native extension capability set.
 * This small platform adapter has no browser ownership/recovery or capture machinery. */
export async function focusCodexChromeTab(tabId: number, assertCurrent?:()=>Promise<void>): Promise<{ success: boolean; error?: string; targetUnavailable?: boolean }> {
  if (!Number.isSafeInteger(tabId) || tabId <= 0) throw new Error('Invalid native Chrome tab ID.');
  await assertCurrent?.();
  if (process.platform === 'win32') return focusNativeChromeTab(tabId);
  if (process.platform !== 'darwin') return { success: false, error: 'Native tab focus is not implemented on this platform.' };
  let chromeRunning = false;
  try {
    // AppleScript application addressing can launch an app; refuse before invoking it.
    await runFile('/usr/bin/pgrep', ['-x', 'Google Chrome'], { timeout: 1500, maxBuffer: 1024 });
    chromeRunning = true;
    const script = `tell application id "com.google.Chrome"
      set foundWindow to missing value
      set foundIndex to 0
      repeat with w in windows
        repeat with i from 1 to count of tabs of w
          if (id of tab i of w as text) is "${tabId}" then
            if foundWindow is not missing value then error "Ambiguous native tab ID"
            set foundWindow to contents of w
            set foundIndex to i as integer
          end if
        end repeat
      end repeat
      if foundWindow is missing value then error "Native tab is closed or unavailable"
      set active tab index of foundWindow to foundIndex
      set index of foundWindow to 1
      activate
      if (id of active tab of front window as text) is not "${tabId}" then error "Native tab focus verification failed"
      return id of active tab of front window
    end tell`;
    await assertCurrent?.();
    const result = await runFile('/usr/bin/osascript', ['-e', script], { timeout: 5000, maxBuffer: 2048 });
    return result.stdout.trim() === String(tabId) ? { success: true } : { success: false, error: 'Native tab focus verification failed.' };
  } catch (error) {
    const details = error as { stderr?: string; code?: string | number };
    return { success: false, targetUnavailable: (!chromeRunning && details.code === 1) || details.stderr?.includes('Native tab is closed or unavailable'), error: details.stderr?.includes('-1743')
      ? 'Chrome automation permission is required for native tab focus.'
      : 'Native Chrome tab focus failed; the tab was not substituted or retried.' };
  }
}

/** Uses the preinstalled Codex extension. Native app elicitation is denied. */
export class CodexBrowserService extends CodexComputerService {
  constructor() { super(true); }
}
