const INTERNAL_ADMIN_EMAIL_PARTS = ['allen', 'aglit.ai'] as const;

export function getInternalAdminEmail(): string {
  return INTERNAL_ADMIN_EMAIL_PARTS.join('@');
}

export function isInternalAdminEmail(email: string | null | undefined): boolean {
  return typeof email === 'string' && email.trim().toLowerCase() === getInternalAdminEmail();
}
