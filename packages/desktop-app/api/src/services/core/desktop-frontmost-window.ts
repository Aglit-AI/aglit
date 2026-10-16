/** Window lists may be sorted by area for capture; app-level focus marks multiple windows. */
export function selectFrontmostDesktopWindow<
  T extends { isFrontmost?: boolean; zOrderIndex?: number },
>(windows: readonly T[]): T | null {
  const focused = windows.filter(window => window.isFrontmost);
  if (!focused.length) return windows[0] ?? null;
  return focused.reduce((best, window) => {
    const bestOrder = typeof best.zOrderIndex === 'number' ? best.zOrderIndex : Infinity;
    const order = typeof window.zOrderIndex === 'number' ? window.zOrderIndex : Infinity;
    return order < bestOrder ? window : best;
  });
}
