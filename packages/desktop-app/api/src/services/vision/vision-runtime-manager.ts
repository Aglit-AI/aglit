export function isVisionRuntimeReady(): boolean {
  return false;
}

export async function ensureVisionRuntimeInstall(_options?: Record<string, unknown>): Promise<boolean> {
  return false;
}

export function ensureVisionRuntimeInBackground(_reason: string): void {
  return;
}
