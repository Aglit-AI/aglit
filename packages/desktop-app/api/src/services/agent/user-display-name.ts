export interface UserNameContext {
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
  email?: string | null;
}

const EMAIL_LOCAL_SEPARATORS = /[._+\-]/;

function firstNonEmptyToken(value?: string | null): string | undefined {
  const token = value?.trim().split(/\s+/).find(Boolean);
  return token || undefined;
}

export function givenNameFromEmail(email?: string | null): string | undefined {
  const local = email?.trim().split('@')[0];
  if (!local) {
    return undefined;
  }

  const rawToken = local.split(EMAIL_LOCAL_SEPARATORS).find(part => /[A-Za-z]/.test(part));
  if (!rawToken) {
    return undefined;
  }

  const token = rawToken.replace(/[^A-Za-z'-]/g, '');
  if (!token) {
    return undefined;
  }

  return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
}

export function resolveUserGivenName(input: UserNameContext): string | undefined {
  const explicit = input.firstName?.trim();
  if (explicit) {
    return explicit;
  }

  const fromDisplayName = firstNonEmptyToken(input.name);
  if (fromDisplayName) {
    return fromDisplayName;
  }

  return givenNameFromEmail(input.email);
}
