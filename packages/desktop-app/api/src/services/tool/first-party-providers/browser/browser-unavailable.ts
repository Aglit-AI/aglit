export const BACKGROUND_BROWSER_UNAVAILABLE = {
  status: 'unavailable',
  code: 'no_safe_background_window',
  error:
    'No safe background Chrome window is available. Background browser operations require an existing extension-bearing Chrome window; foreground activation and window bootstrap are disabled.',
} as const;

export function isBackgroundBrowserUnavailable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    message.includes('No safe background Chrome window is available') ||
    message.includes('No active browser session found') ||
    message.includes('No current window')
  );
}
