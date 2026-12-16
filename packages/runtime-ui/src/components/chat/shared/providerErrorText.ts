/**
 * A failure the service reports as its own (5xx) is not an account problem, even when its
 * reason quotes a 401 or 403 from further down, e.g. "unexpected status 503 ... (403 ...)".
 */
export const reportsServerFault = (value: string): boolean =>
  /\b(?:unexpected status|https?|status|error)\s*:?\s*5\d\d\b/i.test(value);

// Reason codes Aglit's own gateway, team pool and guest checks answer with. `invalid_grant`
// is left out on purpose: it is the provider's OAuth refresh failure, a real account problem.
const AGLIT_REFUSAL_CODE = /\b(active_customer_owner_session_required|original_customer_session_scope_required|local_customer_guest_required|guest_pool_selection_required|guest_configuration_grant_unavailable|team_pool_[a-z_]+|team_device_unavailable|verified_computer_required|device_forbidden(?:_peer_[a-z0-9_]+)?|receiver_refused|enrollment_pairing_required|local_model_owner_unavailable|local_model_pool_unavailable|native_browser_device_required|missing_authenticated_user|computer_not_in_grant|grant_expired|bootstrap_grant_[a-z_]+|invalid_bootstrap_grant)\b/;

/**
 * The reason code when Aglit refused the model request (a 401 or 403 of its own), or null.
 * Such a refusal says nothing about the provider account, so it must not ask the person
 * to verify or sign in to that account again.
 */
export const aglitRefusalCode = (value: string): string | null => {
  const named = value.match(AGLIT_REFUSAL_CODE)?.[1];
  if (named) return named;
  if (!/aglit_model_proxy_error|guest_model_unavailable/.test(value)) return null;
  return value.match(/"code"\s*:\s*"([a-z0-9_]{3,64})"/i)?.[1] ?? 'aglit_model_proxy_error';
};
