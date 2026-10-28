const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const normalizeRemoteDesktopViewerEmail = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const email = value.trim();
  if (!EMAIL_PATTERN.test(email)) return null;
  return email;
};

export const uniqueRemoteDesktopViewerEmails = (emails: readonly unknown[]): string[] => {
  const byNormalized = new Map<string, string>();
  for (const value of emails) {
    const email = normalizeRemoteDesktopViewerEmail(value);
    if (!email) continue;
    const key = email.toLowerCase();
    if (!byNormalized.has(key)) byNormalized.set(key, email);
  }
  return [...byNormalized.values()].sort((left, right) =>
    left.localeCompare(right, undefined, { sensitivity: 'base' })
  );
};

export const formatRemoteDesktopConnectedAccountsWarning = (
  emails: readonly string[]
): string | null => {
  const uniqueEmails = uniqueRemoteDesktopViewerEmails(emails);
  if (uniqueEmails.length < 2) return null;
  return `Multiple accounts are connected: ${uniqueEmails.join(', ')}`;
};
