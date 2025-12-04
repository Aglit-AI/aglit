import * as path from 'path';
import * as fs from 'fs';
import { execSync } from 'child_process';

// Cache for app icons to avoid repeated lookups
const appIconCache = new Map<string, string | null>();

/**
 * Get the app icon as a base64 PNG data URL for a given bundleId.
 * Uses mdfind to locate the app bundle and sips to convert the icon to PNG.
 * Results are cached to avoid repeated lookups.
 *
 * @param bundleId - The bundle identifier (e.g., "com.apple.Safari")
 * @returns base64 data URL or null if icon not found
 */
export async function getAppIconBase64(bundleId: string): Promise<string | null> {
  if (!bundleId) return null;

  if (appIconCache.has(bundleId)) {
    return appIconCache.get(bundleId) || null;
  }

  try {
    // Use mdfind to get the app path from bundleId
    const appPath = execSync(
      `mdfind "kMDItemCFBundleIdentifier == '${bundleId}'" | head -1`,
      { encoding: 'utf-8', timeout: 2000 }
    ).trim();

    if (!appPath) {
      appIconCache.set(bundleId, null);
      return null;
    }

    // Read Info.plist to get the icon file name
    const infoPlistPath = path.join(appPath, 'Contents', 'Info.plist');
    if (!fs.existsSync(infoPlistPath)) {
      appIconCache.set(bundleId, null);
      return null;
    }

    // Use defaults to read the icon file name from plist
    let iconFileName: string;
    try {
      iconFileName = execSync(
        `defaults read "${infoPlistPath}" CFBundleIconFile 2>/dev/null || defaults read "${infoPlistPath}" CFBundleIconName 2>/dev/null`,
        { encoding: 'utf-8', timeout: 1000 }
      ).trim();
    } catch {
      iconFileName = 'AppIcon';
    }

    // Add .icns extension if not present
    if (!iconFileName.endsWith('.icns')) {
      iconFileName += '.icns';
    }

    const iconPath = path.join(appPath, 'Contents', 'Resources', iconFileName);
    const tmpPng = `/tmp/icon-${bundleId.replace(/\./g, '-')}-${Date.now()}.png`;

    // Try the main icon path first
    if (fs.existsSync(iconPath)) {
      try {
        execSync(`sips -s format png "${iconPath}" --out "${tmpPng}" --resampleHeight 64 2>/dev/null`, {
          timeout: 2000,
        });
        const pngData = fs.readFileSync(tmpPng);
        fs.unlinkSync(tmpPng);
        const base64 = `data:image/png;base64,${pngData.toString('base64')}`;
        appIconCache.set(bundleId, base64);
        return base64;
      } catch {
        // Fall through to fallbacks
      }
    }

    // Try common fallback names
    const fallbacks = ['AppIcon.icns', 'app.icns', 'Icon.icns'];
    for (const fallback of fallbacks) {
      const fallbackPath = path.join(appPath, 'Contents', 'Resources', fallback);
      if (fs.existsSync(fallbackPath)) {
        try {
          execSync(`sips -s format png "${fallbackPath}" --out "${tmpPng}" --resampleHeight 64 2>/dev/null`, {
            timeout: 2000,
          });
          const pngData = fs.readFileSync(tmpPng);
          fs.unlinkSync(tmpPng);
          const base64 = `data:image/png;base64,${pngData.toString('base64')}`;
          appIconCache.set(bundleId, base64);
          return base64;
        } catch {
          continue;
        }
      }
    }

    appIconCache.set(bundleId, null);
    return null;
  } catch (error) {
    appIconCache.set(bundleId, null);
    return null;
  }
}

/**
 * Preload icons for multiple bundle IDs in parallel.
 * Useful for warming the cache when listing multiple apps.
 */
export async function preloadAppIcons(bundleIds: string[]): Promise<void> {
  await Promise.all(bundleIds.map(id => getAppIconBase64(id)));
}

/**
 * Get cached icon if available, without triggering a lookup.
 */
export function getCachedAppIcon(bundleId: string): string | null | undefined {
  return appIconCache.get(bundleId);
}

/**
 * Clear the icon cache (useful for testing or memory management).
 */
export function clearAppIconCache(): void {
  appIconCache.clear();
}
