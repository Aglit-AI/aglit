import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';

const TAG = 'aglit-large-send';
let release: ReturnType<typeof setTimeout> | null = null;

/**
 * A sleeping screen suspends the app and stops a send that takes minutes. Encrypting and
 * then signing each restart this timer; it ends by itself, so nothing can leave it on.
 */
export function keepScreenOnForLargeSend(messageLength: number): void {
  if (release) clearTimeout(release);
  void activateKeepAwakeAsync(TAG).catch(error => console.warn('[large send] Keep awake failed:', error));
  release = setTimeout(() => {
    release = null;
    void deactivateKeepAwake(TAG).catch(() => {});
  }, 60_000 + messageLength / 100);
}
