export type RemoteSessionStatus = 'active' | 'revoked' | 'expired';

export interface RemoteSessionLocation {
  city?: string | null;
  region?: string | null;
  country?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  timezone?: string | null;
  accuracyRadiusKm?: number | null;
  lookupSource?: string | null;
  resolvedAt?: string | null;
}

export interface RemoteClientSession {
  sessionId: string;
  userEmail: string;
  deviceFingerprint: string;
  deviceLabel: string;
  userAgent?: string | null;
  userAgentSummary?: string | null;
  ipAddress?: string | null;
  location?: RemoteSessionLocation | null;
  createdAt: string;
  lastAccessedAt: string | null;
  expiresAt: string | null;
  revokedAt?: string | null;
  status: RemoteSessionStatus;
}

export type RemoteTwoFactorChallengeStatus = 'pending' | 'verified' | 'expired' | 'revoked';

export interface RemoteTwoFactorChallenge {
  challengeId: string;
  userEmail: string;
  deviceFingerprint: string;
  deviceLabel: string;
  userAgent?: string | null;
  userAgentSummary?: string | null;
  ipAddress?: string | null;
  code?: string | null;
  createdAt: string;
  expiresAt: string;
  verifiedAt?: string | null;
  revokedAt?: string | null;
  attempts: number;
  lastAttemptAt?: string | null;
  status: RemoteTwoFactorChallengeStatus;
}

export interface RemoteSessionSummary {
  sessions: RemoteClientSession[];
  challenges: RemoteTwoFactorChallenge[];
}

export type RemoteSessionFailureReason =
  | 'missing_session'
  | 'invalid_session'
  | 'revoked'
  | 'expired'
  | 'two_factor_disabled'
  | 'challenge_required';

export interface RemoteSessionAuthStatus {
  authenticated: boolean;
  requiresTwoFactor: boolean;
  sessionId?: string | null;
  challenge?: {
    challengeId: string;
    deviceLabel: string;
    userAgentSummary?: string | null;
    expiresAt: string;
    createdAt: string;
  } | null;
  reason?: RemoteSessionFailureReason;
}

export type RemoteChallengeVerificationFailure =
  | 'challenge_not_found'
  | 'challenge_expired'
  | 'challenge_revoked'
  | 'invalid_code'
  | 'already_verified'
  | 'two_factor_disabled';

export interface RemoteChallengeVerificationResult {
  success: boolean;
  sessionToken?: string;
  session?: RemoteClientSession;
  reason?: RemoteChallengeVerificationFailure;
  message?: string;
}
