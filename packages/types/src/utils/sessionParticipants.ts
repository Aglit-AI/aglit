const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;

export const normalizeParticipantEmail = (value: unknown): string => {
  if (typeof value !== 'string') {
    return '';
  }
  const normalized = value.trim().toLowerCase();
  return EMAIL_PATTERN.test(normalized) ? normalized : '';
};

export const normalizeParticipantEmails = (value: unknown): string[] => {
  const source = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return Array.from(
    new Set(source.map(normalizeParticipantEmail).filter((email): email is string => Boolean(email)))
  );
};

export const participantDisplayName = (email: string): string => {
  const local = email.split('@')[0]?.trim() ?? '';
  if (!local) {
    return email;
  }
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
};
