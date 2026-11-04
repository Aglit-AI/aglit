export function formatAppStreamLabel(
  appName?: string | null,
  windowTitle?: string | null,
  appId?: string | null
): string {
  const app = appName?.trim() || null;
  const window = windowTitle?.trim() || null;

  // If we have both and they're different, use "App: Window" format
  if (app && window && app.toLowerCase() !== window.toLowerCase()) {
    return `${app}: ${window}`;
  }

  // Otherwise use whichever is available
  return app || window || appId || 'App';
}
