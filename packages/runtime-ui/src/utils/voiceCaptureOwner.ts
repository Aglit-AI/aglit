let stopActive: (() => void) | null = null;

/** Native and local adapters share one microphone owner per renderer. */
export function claimVoiceCapture(stop: () => void): void {
  if (stopActive !== stop) stopActive?.();
  stopActive = stop;
}

export function releaseVoiceCapture(stop: () => void): void {
  if (stopActive === stop) stopActive = null;
}
