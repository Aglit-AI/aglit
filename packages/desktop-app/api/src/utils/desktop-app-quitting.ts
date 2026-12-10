export const isDesktopAppQuitting = (): boolean => {
  // The updater stops providers before it quits; see computer-use-update.ts.
  if ((process as any)[Symbol.for('aglit.provider-update-retirement.v1')] === true) return true;
  try {
    const { app } = require('electron') as typeof import('electron');
    return Boolean((app as any)?.isQuitting);
  } catch {
    return false;
  }
};
