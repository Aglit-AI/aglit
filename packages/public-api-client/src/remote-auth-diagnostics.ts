/** Local auth breadcrumbs. Never accept request bodies, errors, identifiers or keys. */
const STORAGE_KEY = 'aglit.remote-auth-diagnostics.v1';
const LIMIT = 100;
const events = ['grant_cache_rejected', 'grant_keys_unavailable', 'grant_proof_unavailable',
  'grant_restore_result', 'verification_prompt', 'native_restore_result'] as const;
type Event = typeof events[number];
const reasons = new Set(['unknown', 'missing_pairing', 'cache_read_failed', 'cache_oversized',
  'cache_invalid_shape', 'cache_entries_rejected', 'no_target_grant', 'no_matching_client',
  'keys_unavailable', 'issuer_unpinned', 'grant_verification_failed', 'proof_unavailable',
  'missing_session_after_bootstrap', 'active_challenge', 'transport_failed', 'authenticated',
  'device_unavailable', 'tunnel_unreachable', 'key_enrollment_required',
  'enrollment_unavailable', 'enrollment_pairing_required', 'challenge_required',
  'invalid_session', 'revoked', 'expired', 'signature_required', 'invalid_signature',
  'signature_expired', 'invalid_timestamp', 'nonce_reused', 'no_signing_key',
  'signing_key_missing', 'no_encryption_key', 'client_key_mismatch', 'e2e_decrypt_failed',
  'public_session_expired', 'csrf_invalid', 'remote_session_forbidden']);
export function remoteAuthDiagnosticReason(value: unknown): string {
  if (typeof value !== 'string') return 'unknown';
  if (reasons.has(value) || /^session_resume_denied_(scope|destination|session|keys|missing_server_key|signing_key|signing_algorithm|encryption_key|encryption_algorithm|possession(_(invalid_signature|signature_expired|nonce_reused))?|account|context)$/.test(value)) return value;
  return 'unknown';
}
type Details = {
  reason?: unknown; status?: number; candidates?: number; rejected?: number; expired?: number;
  missingKeys?: number; missingPins?: number; invalidGrants?: number;
  hadSession?: boolean; hadGrant?: boolean; hasChallenge?: boolean; forceReset?: boolean;
  native?: boolean; wasAuthenticated?: boolean;
};
type RecordEntry = { at: number; event: Event; reason: string } & Omit<Details, 'reason'>;
const numbers = ['status', 'candidates', 'rejected', 'expired', 'missingKeys', 'missingPins', 'invalidGrants'] as const;
const flags = ['hadSession', 'hadGrant', 'hasChallenge', 'forceReset', 'native', 'wasAuthenticated'] as const;
function entry(event: Event, details: Details, at: number): RecordEntry {
  const record: RecordEntry = { at, event, reason: remoteAuthDiagnosticReason(details.reason) };
  for (const key of numbers) {
    const value = details[key];
    if (typeof value === 'number' && Number.isFinite(value)) record[key] = Math.max(0, Math.min(1000000, Math.trunc(value)));
  }
  for (const key of flags) if (typeof details[key] === 'boolean') record[key] = details[key];
  return record;
}
export function readRemoteAuthDiagnostics(): RecordEntry[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw || raw.length > 65536) return [];
    const saved: unknown = JSON.parse(raw);
    if (!Array.isArray(saved)) return [];
    return saved.slice(-LIMIT).flatMap(value => {
      if (!value || !events.includes(value.event) || !Number.isSafeInteger(value.at)) return [];
      return [entry(value.event, value, value.at)];
    });
  } catch { return []; }
}
const previous = new Map<string, number>();
/** Bounded local history survives a browser reload; console remains available on native. */
export function logRemoteAuthDiagnostic(event: Event, details: Details = {}): void {
  try {
    const at = Date.now();
    const record = entry(event, details, at);
    const signature = JSON.stringify({ ...record, at: 0 });
    const lastAt = previous.get(signature);
    if (lastAt !== undefined && at - lastAt < 30000) return;
    if (previous.size >= LIMIT) {
      const oldest = previous.keys().next().value;
      if (oldest !== undefined) previous.delete(oldest);
    }
    previous.set(signature, at);
    console.warn('[RemoteAuthDiagnostic]', record);
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify([...readRemoteAuthDiagnostics(), record].slice(-LIMIT)));
    }
  } catch { /* Diagnostics must never affect authentication or require storage access. */ }
}
