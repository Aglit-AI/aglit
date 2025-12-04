/**
 * App Scripting Registry
 *
 * Provides information about how different applications can be automated/scripted.
 * This helps LLMs understand what scripting capabilities are available for each app.
 */

import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);

/**
 * Scripting language information
 */
export interface ScriptingLanguage {
  language: string;
  library?: string;
  examples?: string[];
  documentation?: string;
}

/**
 * AppleScript dictionary information
 */
export interface AppleScriptDictionary {
  hasScriptingSupport: boolean;
  suites?: string[];
  commands?: string[];
  classes?: string[];
}

/**
 * App scripting information
 */
export interface AppScriptingInfo {
  bundleId: string;
  appName: string;
  scriptingLanguages: ScriptingLanguage[];
  applescriptDictionary?: AppleScriptDictionary;
  automationHints?: string[];
}

/**
 * Static registry of known app scripting capabilities
 */
export const KNOWN_APP_SCRIPTING: Record<string, Omit<AppScriptingInfo, 'bundleId'>> = {
  // 3D / Design
  'org.blenderfoundation.blender': {
    appName: 'Blender',
    scriptingLanguages: [
      {
        language: 'Python',
        library: 'bpy',
        examples: [
          'import bpy; bpy.ops.mesh.primitive_cube_add()',
          'bpy.context.object.location = (0, 0, 0)',
          'bpy.ops.export_scene.gltf(filepath="model.glb")',
        ],
        documentation: 'https://docs.blender.org/api/current/',
      },
    ],
    automationHints: [
      'Blender has a Python console accessible via Scripting workspace',
      'Use bpy.ops for operators, bpy.data for data access',
      'Scripts can be run via Text Editor > Run Script',
    ],
  },
  'org.freecad.FreeCAD': {
    appName: 'FreeCAD',
    scriptingLanguages: [
      {
        language: 'Python',
        library: 'FreeCAD, Part, Draft, Sketcher',
        examples: [
          'import FreeCAD; FreeCAD.newDocument()',
          'import Part; Part.makeCylinder(5, 10)',
          'FreeCAD.ActiveDocument.recompute()',
        ],
        documentation: 'https://wiki.freecad.org/Power_users_hub',
      },
    ],
    automationHints: [
      'FreeCAD has a Python console in View > Panels > Python Console',
      'Use Part module for solid modeling',
      'Use Draft module for 2D drafting',
    ],
  },
  'com.autodesk.AutoCAD': {
    appName: 'AutoCAD',
    scriptingLanguages: [
      {
        language: 'AutoLISP',
        examples: ['(command "LINE" "0,0" "10,10" "")'],
      },
      {
        language: 'Python',
        library: 'pyautocad',
        examples: ['from pyautocad import Autocad; acad = Autocad()'],
      },
    ],
    automationHints: ['Use command line for direct input'],
  },

  // Office
  'com.microsoft.Excel': {
    appName: 'Microsoft Excel',
    scriptingLanguages: [
      {
        language: 'VBA',
        examples: [
          'Range("A1").Value = "Hello"',
          'ActiveSheet.Cells(1,1).Formula = "=SUM(A2:A10)"',
        ],
      },
      {
        language: 'AppleScript',
        examples: [
          'tell application "Microsoft Excel" to set value of cell "A1" to "Hello"',
        ],
      },
    ],
    automationHints: [
      'Excel supports AppleScript for basic operations',
      'VBA Editor accessible via Tools > Macro > Visual Basic Editor',
    ],
  },
  'com.microsoft.Word': {
    appName: 'Microsoft Word',
    scriptingLanguages: [
      {
        language: 'VBA',
        examples: ['Selection.TypeText "Hello World"'],
      },
      {
        language: 'AppleScript',
        examples: [
          'tell application "Microsoft Word" to make new document',
        ],
      },
    ],
    automationHints: ['Word supports AppleScript for document automation'],
  },
  'com.apple.iWork.Numbers': {
    appName: 'Numbers',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: [
          'tell application "Numbers" to set value of cell "A1" of table 1 of sheet 1 of document 1 to "Hello"',
        ],
      },
    ],
    automationHints: ['Numbers has full AppleScript support'],
  },
  'com.apple.iWork.Pages': {
    appName: 'Pages',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: ['tell application "Pages" to make new document'],
      },
    ],
    automationHints: ['Pages has full AppleScript support'],
  },
  'com.apple.iWork.Keynote': {
    appName: 'Keynote',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: [
          'tell application "Keynote" to start slideshow of front document',
        ],
      },
    ],
    automationHints: ['Keynote supports AppleScript for presentations'],
  },

  // Development
  'com.apple.dt.Xcode': {
    appName: 'Xcode',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: [
          'tell application "Xcode" to build front workspace document',
        ],
      },
    ],
    automationHints: [
      'Use xcodebuild CLI for advanced build automation',
      'AppleScript can control basic Xcode operations',
    ],
  },
  'com.microsoft.VSCode': {
    appName: 'Visual Studio Code',
    scriptingLanguages: [
      {
        language: 'JavaScript/TypeScript',
        library: 'VS Code Extension API',
        examples: [
          'vscode.commands.executeCommand("editor.action.formatDocument")',
        ],
        documentation: 'https://code.visualstudio.com/api',
      },
    ],
    automationHints: [
      'Use Command Palette (Cmd+Shift+P) for commands',
      'Extensions can be automated via their APIs',
    ],
  },

  // Browsers
  'com.google.Chrome': {
    appName: 'Google Chrome',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: [
          'tell application "Google Chrome" to set URL of active tab of front window to "https://example.com"',
          'tell application "Google Chrome" to execute active tab of front window javascript "document.title"',
        ],
      },
      {
        language: 'JavaScript',
        examples: ['window.location.href = "https://example.com"'],
      },
    ],
    automationHints: [
      'Enable "Allow JavaScript from Apple Events" in View > Developer menu',
      'Can execute JavaScript in tabs via AppleScript',
    ],
  },
  'com.apple.Safari': {
    appName: 'Safari',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: [
          'tell application "Safari" to set URL of current tab of front window to "https://example.com"',
          'tell application "Safari" to do JavaScript "document.title" in current tab of front window',
        ],
      },
    ],
    automationHints: [
      'Safari has full AppleScript support',
      'Enable Develop menu for JavaScript execution',
    ],
  },

  // Terminals
  'com.apple.Terminal': {
    appName: 'Terminal',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: [
          'tell application "Terminal" to do script "ls -la"',
          'tell application "Terminal" to return contents of selected tab of front window',
        ],
      },
    ],
    automationHints: [
      'Can execute shell commands via AppleScript',
      'Can read terminal contents for output capture',
    ],
  },
  'com.googlecode.iterm2': {
    appName: 'iTerm',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: [
          'tell application "iTerm" to tell current session of current tab of current window to write text "ls -la"',
          'tell application "iTerm" to tell current session of current tab of current window to return contents',
        ],
      },
      {
        language: 'Python',
        library: 'iterm2',
        examples: ['import iterm2; async with iterm2.Connection.async_() as connection: ...'],
        documentation: 'https://iterm2.com/python-api/',
      },
    ],
    automationHints: [
      'iTerm has extensive AppleScript support',
      'Python API available for advanced automation',
    ],
  },

  // Media
  'com.apple.Music': {
    appName: 'Music',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: [
          'tell application "Music" to play',
          'tell application "Music" to set sound volume to 50',
        ],
      },
    ],
    automationHints: ['Music has full AppleScript support for playback control'],
  },
  'com.spotify.client': {
    appName: 'Spotify',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: [
          'tell application "Spotify" to play track "spotify:track:xxx"',
        ],
      },
    ],
    automationHints: ['Spotify supports basic AppleScript for playback'],
  },

  // Productivity
  'com.apple.Notes': {
    appName: 'Notes',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: [
          'tell application "Notes" to make new note with properties {body:"Hello World"}',
        ],
      },
    ],
    automationHints: ['Notes has AppleScript support for creating/reading notes'],
  },
  'com.apple.reminders': {
    appName: 'Reminders',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: [
          'tell application "Reminders" to make new reminder with properties {name:"Buy milk"}',
        ],
      },
    ],
    automationHints: ['Reminders has AppleScript support for task management'],
  },
  'com.apple.mail': {
    appName: 'Mail',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: [
          'tell application "Mail" to make new outgoing message with properties {subject:"Hello", content:"World"}',
        ],
      },
    ],
    automationHints: ['Mail has extensive AppleScript support for email automation'],
  },

  // System
  'com.apple.finder': {
    appName: 'Finder',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: [
          'tell application "Finder" to open folder "Documents" of home',
          'tell application "Finder" to duplicate selection',
        ],
      },
    ],
    automationHints: ['Finder has full AppleScript support for file operations'],
  },
  'com.apple.systempreferences': {
    appName: 'System Preferences',
    scriptingLanguages: [
      {
        language: 'AppleScript',
        examples: [
          'tell application "System Preferences" to reveal pane "com.apple.preference.security"',
        ],
      },
    ],
    automationHints: ['Can open specific preference panes via AppleScript'],
  },
};

/**
 * Get scripting information for an app
 */
export function getAppScriptingInfo(bundleId: string): AppScriptingInfo | null {
  const info = KNOWN_APP_SCRIPTING[bundleId];
  if (!info) {
    return null;
  }
  return { bundleId, ...info };
}

/**
 * Check if an app has an AppleScript dictionary (sdef)
 */
export async function hasAppleScriptSupport(bundleId: string): Promise<boolean> {
  if (process.platform !== 'darwin') {
    return false;
  }

  try {
    // Try to get the scripting dictionary
    const { stdout } = await execAsync(
      `osascript -e 'tell application id "${bundleId}" to return name'`,
      { timeout: 5000 }
    );
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

/**
 * Get AppleScript dictionary summary for an app
 * Uses sdef to extract scripting dictionary information
 */
export async function getAppleScriptDictionary(
  bundleId: string
): Promise<AppleScriptDictionary | null> {
  if (process.platform !== 'darwin') {
    return null;
  }

  try {
    // Find the app path
    const { stdout: appPath } = await execAsync(
      `mdfind "kMDItemCFBundleIdentifier == '${bundleId}'" | head -1`,
      { timeout: 5000 }
    );

    if (!appPath.trim()) {
      return null;
    }

    // Try to get sdef (scripting definition)
    try {
      const { stdout: sdef } = await execAsync(`sdef "${appPath.trim()}"`, {
        timeout: 10000,
        maxBuffer: 1024 * 1024, // 1MB
      });

      if (!sdef.trim()) {
        return { hasScriptingSupport: false };
      }

      // Parse the sdef XML to extract key information
      const suites: string[] = [];
      const commands: string[] = [];
      const classes: string[] = [];

      // Extract suite names
      const suiteMatches = sdef.matchAll(/<suite[^>]*name="([^"]+)"/g);
      for (const match of suiteMatches) {
        suites.push(match[1]);
      }

      // Extract command names (limit to first 20)
      const commandMatches = sdef.matchAll(/<command[^>]*name="([^"]+)"/g);
      let commandCount = 0;
      for (const match of commandMatches) {
        if (commandCount++ >= 20) break;
        commands.push(match[1]);
      }

      // Extract class names (limit to first 20)
      const classMatches = sdef.matchAll(/<class[^>]*name="([^"]+)"/g);
      let classCount = 0;
      for (const match of classMatches) {
        if (classCount++ >= 20) break;
        classes.push(match[1]);
      }

      return {
        hasScriptingSupport: true,
        suites: suites.length > 0 ? suites : undefined,
        commands: commands.length > 0 ? commands : undefined,
        classes: classes.length > 0 ? classes : undefined,
      };
    } catch {
      // App doesn't have sdef, try basic AppleScript check
      const hasSupport = await hasAppleScriptSupport(bundleId);
      return { hasScriptingSupport: hasSupport };
    }
  } catch {
    return null;
  }
}

/**
 * Get combined scripting info including both static registry and dynamic sdef lookup
 */
export async function getFullAppScriptingInfo(bundleId: string): Promise<AppScriptingInfo | null> {
  // Start with static info
  const staticInfo = getAppScriptingInfo(bundleId);

  // Try to get AppleScript dictionary
  const dictionary = await getAppleScriptDictionary(bundleId);

  if (!staticInfo && !dictionary) {
    return null;
  }

  if (!staticInfo && dictionary) {
    // No static info but has AppleScript support
    return {
      bundleId,
      appName: bundleId.split('.').pop() || bundleId,
      scriptingLanguages: dictionary.hasScriptingSupport
        ? [{ language: 'AppleScript' }]
        : [],
      applescriptDictionary: dictionary,
    };
  }

  if (staticInfo) {
    return {
      ...staticInfo,
      applescriptDictionary: dictionary || undefined,
    };
  }

  return null;
}

/**
 * Format scripting info for display in tool results
 */
export function formatScriptingInfoForDisplay(info: AppScriptingInfo): string {
  const lines: string[] = [];

  lines.push(`### Scripting Capabilities for ${info.appName}`);
  lines.push('');

  // Languages
  if (info.scriptingLanguages.length > 0) {
    lines.push('**Supported Scripting Languages:**');
    for (const lang of info.scriptingLanguages) {
      const libraryNote = lang.library ? ` (${lang.library})` : '';
      lines.push(`- ${lang.language}${libraryNote}`);
      if (lang.examples && lang.examples.length > 0) {
        lines.push('  ```');
        for (const example of lang.examples.slice(0, 2)) {
          lines.push(`  ${example}`);
        }
        lines.push('  ```');
      }
    }
    lines.push('');
  }

  // AppleScript dictionary
  if (info.applescriptDictionary?.hasScriptingSupport) {
    lines.push('**AppleScript Dictionary:**');
    if (info.applescriptDictionary.suites?.length) {
      lines.push(`- Suites: ${info.applescriptDictionary.suites.join(', ')}`);
    }
    if (info.applescriptDictionary.commands?.length) {
      lines.push(
        `- Commands: ${info.applescriptDictionary.commands.slice(0, 10).join(', ')}${
          info.applescriptDictionary.commands.length > 10 ? '...' : ''
        }`
      );
    }
    if (info.applescriptDictionary.classes?.length) {
      lines.push(
        `- Classes: ${info.applescriptDictionary.classes.slice(0, 10).join(', ')}${
          info.applescriptDictionary.classes.length > 10 ? '...' : ''
        }`
      );
    }
    lines.push('');
  }

  // Automation hints
  if (info.automationHints && info.automationHints.length > 0) {
    lines.push('**Automation Tips:**');
    for (const hint of info.automationHints) {
      lines.push(`- ${hint}`);
    }
  }

  return lines.join('\n');
}
