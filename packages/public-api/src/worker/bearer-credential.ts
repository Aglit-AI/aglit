/** Canonical credential precedence for account and remote human authentication. */
export const extractBearerCredential = (headers: Headers): string | null => {
  const header = headers.get("authorization");
  const legacyHeader = headers.get("x-aglit-authorization");
  if (header && legacyHeader && header !== legacyHeader) return null;
  const credential = header ?? legacyHeader;
  if (!credential?.startsWith("Bearer ")) return null;
  return credential.slice(7).trim() || null;
};
