import { exec } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

const execAsync = promisify(exec);

/**
 * Open Find My, navigate to the People tab, and search for a friend by name.
 * Uses AppleScript + System Events UI automation.
 */
export async function openAndSearchFriend(name: string): Promise<void> {
  const escapedName = name.replace(/"/g, '\\"').replace(/\\/g, '\\\\');

  const script = `
    tell application "FindMy" to activate
    delay 1.5

    tell application "System Events"
      tell process "FindMy"
        -- Click the People tab in the sidebar
        try
          click button "People" of toolbar 1 of window 1
          delay 0.5
        end try

        -- Try to find and click the search field, then type the name
        try
          set searchField to text field 1 of window 1
          set focused of searchField to true
          set value of searchField to "${escapedName}"
          delay 1
        on error
          -- If no search field, try clicking directly in the people list
          try
            click static text "${escapedName}" of window 1
            delay 0.5
          end try
        end try
      end tell
    end tell
  `;

  await execAsync(`osascript -e '${script.replace(/'/g, "'\"'\"'")}'`, {
    timeout: 15000,
  });
}

/**
 * Capture a screenshot of the Find My window.
 * Returns the path to the saved screenshot.
 */
export async function captureFinMyWindow(): Promise<string> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const screenshotPath = path.join(os.tmpdir(), `findmy-${timestamp}.png`);

  // Get the Find My window ID for targeted capture
  const getWindowScript = `
    tell application "System Events"
      tell process "FindMy"
        set windowId to id of window 1
        return windowId
      end tell
    end tell
  `;

  try {
    const { stdout } = await execAsync(
      `osascript -e '${getWindowScript.replace(/'/g, "'\"'\"'")}'`,
      { timeout: 5000 }
    );
    const windowId = stdout.trim();

    if (windowId) {
      await execAsync(`screencapture -l ${windowId} "${screenshotPath}"`, {
        timeout: 10000,
      });
    } else {
      // Fallback: capture the frontmost window
      await execAsync(`screencapture -w "${screenshotPath}"`, {
        timeout: 10000,
      });
    }
  } catch {
    // Fallback: bring Find My to front and capture it
    await execAsync(`osascript -e 'tell application "FindMy" to activate'`, {
      timeout: 5000,
    });
    await new Promise(resolve => setTimeout(resolve, 500));
    await execAsync(`screencapture -w "${screenshotPath}"`, {
      timeout: 10000,
    });
  }

  if (!fs.existsSync(screenshotPath)) {
    throw new Error('Failed to capture Find My screenshot');
  }

  return screenshotPath;
}
