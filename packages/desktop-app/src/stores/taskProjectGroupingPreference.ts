const STORAGE_KEY = 'aglit:tasks:organize-by-projects:v1';

// Keep this tab-local like the existing Tasks employee selection. This preference grants no scope.
export function readTaskProjectGroupingPreference(): boolean {
  try {
    if (typeof window === 'undefined') return true;
    return window.sessionStorage.getItem(STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function persistTaskProjectGroupingPreference(organizeByProjects: boolean): void {
  try {
    if (typeof window !== 'undefined') {
      window.sessionStorage.setItem(STORAGE_KEY, String(organizeByProjects));
    }
  } catch {
    // The shared store still preserves the setting during navigation when storage is unavailable.
  }
}
