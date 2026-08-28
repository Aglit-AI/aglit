import * as path from 'node:path';

import type { EnumeratedWindow } from './window-management-interface';

export const normalizeFilterValue = (value?: string) =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim().toLowerCase() : null;

export type AppWindowFilterFields = {
  appId?: string | null;
  appName?: string | null;
  title?: string | null;
};

const stripExeSuffix = (value: string): string => value.replace(/\.exe$/i, '');

function matchesAppNeedle(window: AppWindowFilterFields, needle: string): boolean {
  const appId = (window.appId || '').toLowerCase();
  const appName = (window.appName || '').toLowerCase();
  const title = (window.title || '').toLowerCase();
  const appIdBase = stripExeSuffix(path.basename(appId));
  const needleBase = stripExeSuffix(path.basename(needle));

  if (appId && (appId.includes(needle) || needle.includes(appId))) {
    return true;
  }
  if (needleBase && appIdBase && needleBase === appIdBase) {
    return true;
  }
  if (needleBase && (appName.includes(needleBase) || title.includes(needleBase))) {
    return true;
  }
  return appName.includes(needle) || title.includes(needle);
}

/**
 * Match a window against optional appId/appName filters using OR semantics.
 * Windows FileDescription names like "Windows Command Processor" do not contain
 * the process basename ("cmd"), so AND-ing both fields drops listed hwnds.
 */
export function windowMatchesAppFilter(
  window: AppWindowFilterFields,
  filter: { appId?: string | null; appName?: string | null }
): boolean {
  const filterBundle = normalizeFilterValue(filter.appId ?? undefined);
  const filterName = normalizeFilterValue(filter.appName ?? undefined);
  if (!filterBundle && !filterName) {
    return true;
  }
  if (filterBundle && matchesAppNeedle(window, filterBundle)) {
    return true;
  }
  if (filterName && matchesAppNeedle(window, filterName)) {
    return true;
  }
  return false;
}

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
  if (window.id === target.raw || window.windowNumber === target.numeric) {
    return true;
  }
  const windowNumeric = Number(window.id);
  return Number.isFinite(windowNumeric) && windowNumeric === target.numeric;
}

export function extractJsonValue(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) {
    return null;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    // PowerShell progress/CLIXML can prefix the payload. Prefer the last JSON value.
  }
  const objectStart = trimmed.lastIndexOf('{');
  const arrayStart = trimmed.lastIndexOf('[');
  const start = Math.max(objectStart, arrayStart);
  if (start < 0) {
    return null;
  }
  const candidate = trimmed.slice(start);
  try {
    return JSON.parse(candidate);
  } catch {
    return null;
  }
}

export function parseJsonObjectArray<T = Record<string, unknown>>(stdout: string): T[] {
  const parsed = extractJsonValue(stdout);
  if (Array.isArray(parsed)) {
    return parsed as T[];
  }
  if (parsed && typeof parsed === 'object') {
    return [parsed as T];
  }
  return [];
}

export function buildWindowsAppEnumerationFilter(appIdentifier?: string): {
  appId?: string;
  appName?: string;
} {
  const trimmed = typeof appIdentifier === 'string' ? appIdentifier.trim() : '';
  if (!trimmed) {
    return {};
  }
  if (/^\d+$/.test(trimmed)) {
    return {};
  }
  const looksLikePath = /[\\/]/.test(trimmed) || /\.exe$/i.test(trimmed);
  if (looksLikePath) {
    return { appId: trimmed };
  }
  const basename = trimmed.replace(/^.*[\\/]/, '');
  const nameWithoutExt = basename.replace(/\.exe$/i, '');
  return {
    appId: trimmed,
    appName: nameWithoutExt || trimmed,
  };
}
