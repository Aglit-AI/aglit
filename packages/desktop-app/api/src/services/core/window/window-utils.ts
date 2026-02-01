import type { EnumeratedWindow } from './window-management-interface';

export const normalizeFilterValue = (value?: string) =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : null;

export function normalizeWindowIdInput(
  value: string | number
): { raw: string; numeric: number } | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const num = Math.trunc(value);
    return { raw: String(num), numeric: num };
  }
  if (typeof value === 'string') {
    const num = Number(value.trim());
    if (Number.isFinite(num)) {
      return { raw: String(Math.trunc(num)), numeric: Math.trunc(num) };
    }
  }
  // Not a numeric window ID (e.g., terminal ID, file path)
  return null;
}

export function windowMatchesId(
  window: EnumeratedWindow,
  target: { raw: string; numeric: number }
): boolean {
  if (!window) return false;
  return window.id === target.raw || window.windowNumber === target.numeric;
}
