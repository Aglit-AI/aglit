import { container } from 'tsyringe';
import { FileStorageManager } from '../core/file-storage-manager';
import { DesktopService } from '../core/desktop-automation-service';
import { formatFrontmostWindowSummary } from '../core/window/window-recording-service';
import { resolveOsLabel } from '../agent/agent-system-prompt-service';
import { resolveUserGivenName } from '../agent/user-display-name';

interface UserInfoVariables {
  firstName?: string;
  lastName?: string;
  name?: string;
  email?: string;
  timezone?: string;
  locale?: string;
  frontMostApps?: string;
  currentTime?: string;
  os?: string;
}

const SUBSTITUTE_DEBUG = process.env.AGLIT_SUBSTITUTE_DEBUG === '1';
const KNOWLEDGE_VAR_RE = /\$\{\s*knowledge:/i;

async function getUserInfoVariables(recipientEmail?: string): Promise<UserInfoVariables> {
  const vars: UserInfoVariables = {};

  // Always available from the system
  try {
    const resolvedOptions = Intl.DateTimeFormat().resolvedOptions();
    vars.timezone = resolvedOptions.timeZone;
    vars.locale = resolvedOptions.locale;
    const now = new Date();
    const locale = vars.locale || 'en-US';
    vars.currentTime = vars.timezone
      ? now.toLocaleTimeString(locale, {
          timeZone: vars.timezone,
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        })
      : now.toLocaleTimeString(locale, {
          hour: 'numeric',
          minute: '2-digit',
          hour12: true,
        });
  } catch {
    // Ignore errors
  }
  vars.os = resolveOsLabel();

  // Try to get user info from OAuth storage
  // OAuth sessions are stored under 'oauth' namespace with 'sessions' key
  try {
    const storageManager = container.resolve<FileStorageManager>('StorageManager');
    const oauthStorage = await storageManager.get<{
      userSessions?: Record<
        string,
        {
          session?: { isActive?: boolean };
          user: {
            firstName?: string;
            lastName?: string;
            email?: string;
          };
        }
      >;
    } | null>('oauth', 'sessions');

    if (oauthStorage?.userSessions) {
      const sessions = Object.values(oauthStorage.userSessions);
      // Find the active session
      const activeSession = recipientEmail
        ? sessions.find(s => s?.user?.email?.trim().toLowerCase() === recipientEmail.toLowerCase())
        : sessions.find(s => s?.session?.isActive) || sessions[0];
      if (activeSession?.user) {
        if (activeSession.user.firstName) vars.firstName = activeSession.user.firstName;
        if (activeSession.user.lastName) vars.lastName = activeSession.user.lastName;
        if (activeSession.user.email) vars.email = activeSession.user.email;
        vars.firstName = resolveUserGivenName(vars);
        if (vars.firstName || vars.lastName) {
          vars.name = [vars.firstName, vars.lastName].filter(Boolean).join(' ');
        }
      }
    }
  } catch {
    // Ignore errors - user info is optional
  }

  if (recipientEmail) {
    vars.email = recipientEmail;
    vars.firstName = resolveUserGivenName(vars);
    if (vars.firstName || vars.lastName) {
      vars.name = [vars.firstName, vars.lastName].filter(Boolean).join(' ');
    }
  }

  // Try to get frontmost app (best-effort, optional)
  try {
    if (container.isRegistered(DesktopService)) {
      const desktopService = container.resolve(DesktopService);
      const frontMostApps = await resolveFrontmostApp(desktopService);
      if (frontMostApps) {
        vars.frontMostApps = frontMostApps;
      }
    }
  } catch {
    // Ignore errors - frontmost app is optional
  }

  return vars;
}

const resolveFrontmostApp = async (desktopService: DesktopService): Promise<string | null> => {
  const windows = await desktopService.getWindows();
  const summary = formatFrontmostWindowSummary(windows, { maxApps: 10 });
  return summary?.label ?? null;
};

/**
 * Substitute variables in text using JavaScript-like template syntax.
 *
 * Supported syntax:
 * - ${knowledge:variableName} - Namespace syntax for knowledge variables
 * - ${knowledge:variableName || 'fallback'} - With fallback value
 *
 * Supported variables:
 * - name - Full name
 * - firstName - First name
 * - lastName - Last name
 * - email - Email
 * - timezone - Timezone
 * - locale - Locale
 * - frontMostApps - Frontmost apps (up to 10) with window list
 * - currentTime - Local time (hour:minute)
 * - os - Operating system label
 *
 * If a variable doesn't exist and no fallback is provided, it's removed from the text.
 * Handles cleanup of surrounding whitespace/punctuation gracefully.
 */
export async function substituteVariables(text: string, recipientEmail?: string): Promise<string> {
  // Check if text contains any variable patterns
  if (!text.includes('${') || !KNOWLEDGE_VAR_RE.test(text)) {
    return text;
  }

  const vars = await getUserInfoVariables(recipientEmail);
  let result = text;

  // Debug: Log input and vars for troubleshooting
  if (SUBSTITUTE_DEBUG) {
    console.log('[substituteVariables] Input:', JSON.stringify(text));
    console.log('[substituteVariables] vars.currentTime:', vars.currentTime);
  }

  // Replace namespace syntax with optional fallback: ${knowledge:variableName || 'fallback'}
  // Pattern: ${namespace:varName} or ${namespace:varName || 'fallback'} or ${namespace:varName || "fallback"}
  result = result.replace(
    /,?\s*\$\{knowledge:(\w+)(?:\s*\|\|\s*['"]([^'"]+)['"])?\}/g,
    (match, varName, fallback) => {
      if (SUBSTITUTE_DEBUG) {
        console.log(
          '[substituteVariables] Match:',
          JSON.stringify(match),
          'varName:',
          varName,
          'fallback:',
          fallback
        );
      }
      const value = vars[varName as keyof UserInfoVariables];
      if (SUBSTITUTE_DEBUG) {
        console.log('[substituteVariables] Value for', varName, ':', value);
      }
      if (value) {
        // Keep the leading comma/space if present, add the value
        const prefix = match.startsWith(',') ? ', ' : match.match(/^\s*/)?.[0] || '';
        return prefix + value;
      }
      // Use fallback if provided, otherwise remove
      if (fallback) {
        const prefix = match.startsWith(',') ? ', ' : match.match(/^\s*/)?.[0] || '';
        return prefix + fallback;
      }
      return '';
    }
  );

  // Clean up any double spaces left behind
  result = result.replace(/\s{2,}/g, ' ').trim();

  if (SUBSTITUTE_DEBUG) {
    console.log('[substituteVariables] Output:', JSON.stringify(result));
  }
  return result;
}

/**
 * Strip namespace markers (action, emotion, knowledge) from text for display.
 * These markers are for TTS animation/emotion control and shouldn't appear in UI.
 * Pattern: ${namespace:value}, ${namespace:value:option}, ${namespace:value || 'fallback'}
 */
export function stripNamespaceMarkers(text: string): string {
  if (!text || !text.includes('${')) {
    return text;
  }
  // Strip ${action:...}, ${emotion:...}, ${knowledge:...} markers
  // Pattern matches: ${namespace:value} or ${namespace:value:option} or ${namespace:value || 'fallback'}
  const result = text
    .replace(
      /\$\{(?:action|emotion|knowledge):[\w]+(?::[^}|]+)?(?:\s*\|\|\s*['"][^'"]+['"])?\}\s*/gi,
      ''
    )
    .replace(/\s{2,}/g, ' ')
    .trim();
  return result;
}

