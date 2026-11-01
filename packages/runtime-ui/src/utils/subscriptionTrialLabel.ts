/** Display the server-owned deadline without granting or revoking access. */
export function subscriptionTrialLabel(expiresAt: number | null, now: number): string | null {
  if (expiresAt === null || !Number.isFinite(expiresAt)) return null;
  const remaining = expiresAt - now;
  if (remaining <= 0) return 'Free trial ended';
  const days = Math.ceil(remaining / 86400000);
  return `${days} ${days === 1 ? 'day' : 'days'} free remaining`;
}
