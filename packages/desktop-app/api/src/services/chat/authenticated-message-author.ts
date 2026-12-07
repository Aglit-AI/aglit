import type { FileStorageManager } from '../core/file-storage-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../core/oauth-storage-schema';
import { createAuthenticatedUserAuthor } from './message-sender-context';
import { currentModelOwner } from '../provider/user-model-connections';
import type { MessageOrigin } from '@aglit-ai/types';

/** The request boundary supplies identity; a matching saved profile supplies only its name. */
export async function resolveAuthenticatedMessageAuthor(storage: FileStorageManager, email: unknown) {
  const author = createAuthenticatedUserAuthor(email);
  if (!author) return null;
  try {
    const data = await storage.get<UnifiedOAuthStorage>(OAuthStorageHelper.STORAGE_KEY, 'sessions');
    const session = data && OAuthStorageHelper.getExplicitCurrentSession(data);
    const profile = session?.user;
    if (profile?.email?.trim().toLowerCase() === author.id.toLowerCase()) {
      const name = [profile.firstName, profile.lastName].filter(Boolean).join(' ').trim();
      return createAuthenticatedUserAuthor(author.id, name);
    }
  } catch {
    // Profile availability does not change the already verified request principal.
  }
  return author;
}
/** Only call after the local SDK boundary authenticated the enrolled operator. */
export async function resolveLocalSdkMessageAuthor(storage: FileStorageManager, origin?: MessageOrigin, sourceSessionId?: string) {
  const owner = await currentModelOwner(storage).catch(() => null);
  if (!owner) return null;
  const author = await resolveAuthenticatedMessageAuthor(storage, owner.email);
  return author ? { ...author, displayName: `${author.displayName} via CLI${!origin && sourceSessionId ? " · source session " + sourceSessionId : ""}`, role: 'cli', ...(origin ? { origin } : {}) } : null;
}
