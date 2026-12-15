// Frames are requested only for an active native Voice delegation. No disk cache.
type Scope = { callId: string; sessionId: string; employeeId: string };
type Capture = (scope: Scope) => Promise<string[]>;
let capture: Capture | undefined;

export function registerVoiceScreen(source: Capture) {
  capture = source;
}

export async function voiceScreenFrames(scope: Scope): Promise<string[]> {
  return capture ? capture(scope) : [];
}
