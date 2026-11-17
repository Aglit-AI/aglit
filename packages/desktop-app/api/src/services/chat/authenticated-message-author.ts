import type { FileStorageManager } from '../core/file-storage-manager';
import { OAuthStorageHelper, type UnifiedOAuthStorage } from '../core/oauth-storage-schema';
import { createAuthenticatedUserAuthor } from './message-sender-context';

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
