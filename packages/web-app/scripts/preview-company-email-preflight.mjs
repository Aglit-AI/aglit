import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** This checks browser eligibility only. It sends no email, credentials, code,
 * cookies or authentication request, and cannot qualify a login journey. */
export async function verifyPreviewCompanyEmailEligibility(previewOrigin) {
  if (typeof previewOrigin !== 'string' || !/^https:\/\/[a-f0-9]{8}\.aglit-app\.pages\.dev$/.test(previewOrigin)) {
    throw Error('Exact immutable app Pages preview origin required.');
  }
  for (const action of ['request-code', 'verify-code']) {
    const response = await fetch(`https://console.aglit.ai/api/auth/email/${action}`, {
      method: 'OPTIONS', redirect: 'error', credentials: 'omit',
      headers: { Origin: previewOrigin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
      signal: AbortSignal.timeout(15000),
    });
    await response.body?.cancel();
    const allowedMethods = (response.headers.get('access-control-allow-methods') || '').toUpperCase().split(',').map(value => value.trim());
    const allowedHeaders = (response.headers.get('access-control-allow-headers') || '').toLowerCase().split(',').map(value => value.trim());
    if (!response.ok || response.headers.get('access-control-allow-origin') !== previewOrigin ||
        response.headers.get('access-control-allow-credentials') !== 'true' ||
        !allowedMethods.includes('POST') || !allowedHeaders.includes('content-type')) {
      throw Error(`Blocked: ${action} does not admit this preview origin through the existing credentialed CORS policy. No login or publication is qualified.`);
    }
  }
  return { kind: 'aglit-web-company-email-eligibility-v1', previewOrigin, apiOrigin: 'https://console.aglit.ai', cors: 'allowed', loginVerified: false };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw Error('Usage: preview-company-email-preflight.mjs <immutable-app-preview-origin>');
    console.log(JSON.stringify(await verifyPreviewCompanyEmailEligibility(process.argv[2])));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
