/**
 * Unified OAuth Storage Schema
 *
 * This consolidates all user OAuth session and token storage into a single,
 * well-structured format to eliminate confusion and storage bugs.
 */

export interface UnifiedOAuthStorage {
  /**
   * Schema version for future migrations
   */
  version: string;

  /**
   * User authentication sessions
   * Key: sessionId, Value: session data
   */
  userSessions: Record<string, UserOAuthSession>;

  /**
   * Quick lookup for the most recent active session per user
   * Key: userEmail, Value: sessionId
   */
  activeSessionIndex: Record<string, string>;

  /**
   * Metadata about storage
   */
  metadata: {
    lastUpdated: string;
    totalSessions: number;
    activeSessionCount: number;
  };
}

export interface UserOAuthSession {
  sessionId: string;
  user: {
    id: string;
    email: string;
    firstName: string;
    lastName: string;
    provider: 'google' | 'microsoft' | 'github'; // Future extensibility
    providerId: string;
  };
  tokens: {
    accessToken: string;
    refreshToken?: string;
    tokenType: 'Bearer';
    expiresAt: string; // ISO date string
    scopes: string[];
  };
  session: {
    createdAt: string; // ISO date string
    lastActivity: string; // ISO date string
    expiresAt: string; // ISO date string
    isActive: boolean;
  };
}

/**
 * Legacy session format for migration
 */
export interface LegacyUserSession {
  user: any;
  accessToken?: string;
  refreshToken?: string;
  sessionId: string;
  createdAt: string | Date;
  expiresAt: string | Date;
  lastActivity: string | Date;
}

/**
 * Legacy token format for migration
 */
export interface LegacyTokenData {
  accessToken: string;
  userEmail: string;
  userId: string;
  persistedAt: string;
  expiresAt?: string | null;
}

/**
 * Helper functions for OAuth storage operations
 */
export class OAuthStorageHelper {
  static readonly STORAGE_KEY = 'oauth';
  static readonly CURRENT_VERSION = '1.0.0';

  /**
   * Create empty unified storage structure
   */
  static createEmptyStorage(): UnifiedOAuthStorage {
    return {
      version: this.CURRENT_VERSION,
      userSessions: {},
      activeSessionIndex: {},
      metadata: {
        lastUpdated: new Date().toISOString(),
        totalSessions: 0,
        activeSessionCount: 0,
      },
    };
  }

  /**
   * Update storage metadata
   */
  static updateMetadata(storage: UnifiedOAuthStorage): UnifiedOAuthStorage {
    const activeSessions = Object.values(storage.userSessions).filter(s => s.session.isActive);

    return {
      ...storage,
      metadata: {
        lastUpdated: new Date().toISOString(),
        totalSessions: Object.keys(storage.userSessions).length,
        activeSessionCount: activeSessions.length,
      },
    };
  }

  /**
   * Add or update a user session
   */
  static addSession(storage: UnifiedOAuthStorage, session: UserOAuthSession): UnifiedOAuthStorage {
    const updatedStorage = {
      ...storage,
      userSessions: {
        ...storage.userSessions,
        [session.sessionId]: session,
      },
    };

    // Update active session index if this session is active
    if (session.session.isActive) {
      updatedStorage.activeSessionIndex = {
        ...storage.activeSessionIndex,
        [session.user.email]: session.sessionId,
      };
    }

    return this.updateMetadata(updatedStorage);
  }

  /**
   * Remove a session
   */
  static removeSession(storage: UnifiedOAuthStorage, sessionId: string): UnifiedOAuthStorage {
    const session = storage.userSessions[sessionId];
    if (!session) return storage;

    const { [sessionId]: removed, ...remainingSessions } = storage.userSessions;

    // Update active session index
    const updatedIndex = { ...storage.activeSessionIndex };
    if (updatedIndex[session.user.email] === sessionId) {
      delete updatedIndex[session.user.email];
    }

    return this.updateMetadata({
      ...storage,
      userSessions: remainingSessions,
      activeSessionIndex: updatedIndex,
    });
  }

  /**
   * Get active session for a user
   */
  static getActiveSession(storage: UnifiedOAuthStorage, userEmail: string): UserOAuthSession | null {
    const sessionId = storage.activeSessionIndex[userEmail];
    if (!sessionId) return null;

    const session = storage.userSessions[sessionId];
    if (!session || !session.session.isActive) return null;

    return session;
  }

  /**
   * Get most recent session (for desktop app single-user context)
   */
  static getMostRecentSession(storage: UnifiedOAuthStorage): UserOAuthSession | null {
    const sessions = Object.values(storage.userSessions)
      .filter(s => s.session.isActive)
      .sort((a, b) => new Date(b.session.lastActivity).getTime() - new Date(a.session.lastActivity).getTime());

    return sessions[0] || null;
  }

  /**
   * Clean up sessions - ONLY removes sessions marked as inactive (not time-based)
   * Time-based expiry is handled by refresh token validation
   */
  static cleanupExpiredSessions(storage: UnifiedOAuthStorage): UnifiedOAuthStorage {
    const activeSessions: Record<string, UserOAuthSession> = {};
    const updatedIndex: Record<string, string> = {};

    for (const [sessionId, session] of Object.entries(storage.userSessions)) {
      // Only remove sessions that are explicitly marked as inactive
      // Don't use time-based expiry - let refresh token validation handle that
      if (session.session.isActive) {
        activeSessions[sessionId] = session;
        updatedIndex[session.user.email] = sessionId;
      }
    }

    return this.updateMetadata({
      ...storage,
      userSessions: activeSessions,
      activeSessionIndex: updatedIndex,
    });
  }

  /**
   * Migrate legacy session data
   */
  static migrateLegacySession(legacySession: LegacyUserSession): UserOAuthSession {
    return {
      sessionId: legacySession.sessionId,
      user: {
        id: legacySession.user.id,
        email: legacySession.user.email,
        firstName: legacySession.user.firstName || '',
        lastName: legacySession.user.lastName || '',
        provider: 'google', // Default for legacy data
        providerId: legacySession.user.id,
      },
      tokens: {
        accessToken: legacySession.accessToken || '',
        refreshToken: legacySession.refreshToken,
        tokenType: 'Bearer',
        expiresAt: new Date(legacySession.expiresAt).toISOString(),
        scopes: ['email', 'profile'], // Default scopes
      },
      session: {
        createdAt: new Date(legacySession.createdAt).toISOString(),
        lastActivity: new Date(legacySession.lastActivity).toISOString(),
        expiresAt: new Date(legacySession.expiresAt).toISOString(),
        isActive: true,
      },
    };
  }
}