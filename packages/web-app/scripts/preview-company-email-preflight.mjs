import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync, lstatSync } from 'node:fs';
import outputPaths from './web-output-paths.cjs';

/** This checks browser eligibility only. It sends no email, credentials, code,
 * cookies or authentication request, and cannot qualify a login journey. */
export async function verifyPreviewCompanyEmailEligibility(previewOrigin) {
  if (typeof previewOrigin !== 'string' || !/^https:\/\/[a-f0-9]{8}\.aglit-app\.pages\.dev$/.test(previewOrigin)) {
    throw Error('Exact immutable app Pages preview origin required.');
  }
  const file = resolve(outputPaths.outputDirectory('app'), 'company-email-contract.json');
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw Error('Bounded built company email contract required.');
  const contract = JSON.parse(readFileSync(file, 'utf8'));
  const releaseFile = resolve(outputPaths.outputDirectory('app'), 'release.json');
  const releaseStat = lstatSync(releaseFile);
  if (!releaseStat.isFile() || releaseStat.isSymbolicLink() || releaseStat.size > 4096) throw Error('Built app release identity required.');
  const release = JSON.parse(readFileSync(releaseFile, 'utf8'));
  if (contract.version !== 1 || !/^[a-f0-9]{40}$/.test(contract.sourceCommit || '') || contract.credentials !== 'include' ||
      release.version !== 1 || release.entry !== 'app' || release.revision !== contract.sourceCommit ||
      process.env.AGLIT_PIPELINE_SOURCE_COMMIT !== undefined && process.env.AGLIT_PIPELINE_SOURCE_COMMIT !== contract.sourceCommit ||
      !Array.isArray(contract.requests) || contract.requests.length !== 2) throw Error('Built frontend request contract unavailable.');
  for (const [index, request] of contract.requests.entries()) {
    const action = ['request-code', 'verify-code'][index];
    const endpoint = new URL(request.url);
    if (request.method !== 'POST' || endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
        endpoint.pathname !== `/auth/email/${action}`) throw Error('Built frontend company email route differs from the canonical root-target contract.');
    const response = await fetch(endpoint, {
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
  return { kind: 'aglit-web-company-email-eligibility-v1', previewOrigin, sourceCommit: contract.sourceCommit,
    requests: contract.requests, cors: 'allowed', endpointVerified: false, loginVerified: false };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw Error('Usage: preview-company-email-preflight.mjs <immutable-app-preview-origin>');
    console.log(JSON.stringify(await verifyPreviewCompanyEmailEligibility(process.argv[2])));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
