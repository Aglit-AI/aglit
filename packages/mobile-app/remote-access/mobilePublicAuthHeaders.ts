export interface MobilePublicAuthMaterial {
  accessToken?: string | null;
  csrfToken?: string | null;
  sessionId?: string | null;
}

export const buildMobilePublicAuthHeaders = ({
  accessToken,
  csrfToken,
  sessionId,
}: MobilePublicAuthMaterial): Record<string, string> => {
  const normalizedSessionId = sessionId?.trim() || '';
  const normalizedCsrfToken = csrfToken?.trim() || '';
  const normalizedAccessToken = accessToken?.trim() || '';
  const headers: Record<string, string> = {};

  if (normalizedSessionId && normalizedCsrfToken) {
    headers.Cookie = [
      `aglit_session_id=${encodeURIComponent(normalizedSessionId)}`,
      `aglit_public_chat_session=${encodeURIComponent(normalizedSessionId)}`,
      `aglit_csrf_token=${encodeURIComponent(normalizedCsrfToken)}`,
    ].join('; ');
    headers['x-aglit-public-chat-session'] = normalizedSessionId;
    headers['X-AGLIT-CSRF'] = normalizedCsrfToken;
  }

  if (normalizedAccessToken) {
    const bearerToken = normalizedAccessToken.startsWith('Bearer ')
      ? normalizedAccessToken
      : `Bearer ${normalizedAccessToken}`;
    headers.Authorization = bearerToken;
    headers['X-Aglit-Authorization'] = bearerToken;
  }

  return headers;
};
