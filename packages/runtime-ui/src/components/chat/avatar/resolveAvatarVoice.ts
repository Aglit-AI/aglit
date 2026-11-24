/** Cosmetic scene hydration must never hold microphone/voice startup indefinitely. */
export async function resolveAvatarVoice(
  read: () => Promise<{ state: { voice?: string } }>,
  fallback?: string,
  timeoutMs = 1500
): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(read).then(result => result.state.voice ?? fallback).catch(() => fallback),
      new Promise<string | undefined>(resolve => { timer = setTimeout(() => resolve(fallback), timeoutMs); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
