/** Canonical credential precedence for account and remote human authentication. */
export const extractBearerCredential = (headers: Headers): string | null => {
  const header =
    headers.get("x-aglit-authorization") ?? headers.get("authorization");
  if (!header?.startsWith("Bearer ")) return null;
  return header.slice(7).trim() || null;
};
