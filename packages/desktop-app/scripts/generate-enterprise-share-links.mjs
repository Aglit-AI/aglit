import fs from 'node:fs/promises';
import path from 'node:path';

import { loadVanityWorkspaceReport } from './lib/enterprise-vanity-workspace-map.mjs';

const args = process.argv.slice(2);

const readFlagValue = flagName => {
  const flagIndex = args.indexOf(flagName);
  if (flagIndex === -1) {
    return null;
  }
  return args[flagIndex + 1] ?? null;
};

const hasFlag = flagName => args.includes(flagName);

const normalizeToken = value => {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
};

const baseUrl = readFlagValue('--api-base-url') ?? 'http://localhost:49117';
const deviceId = readFlagValue('--device-id') ?? '8430af16469281ea';
const outputPath =
  readFlagValue('--output') ??
  path.resolve(
    process.cwd(),
    `enterprise-share-links-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`
  );
const apiKeyNamePrefix = readFlagValue('--name-prefix') ?? 'Share link';
const packageResourcesPath = readFlagValue('--package-resources');
const includeInternal = hasFlag('--include-aglit');
const requestedHosts = new Set(
  (readFlagValue('--hosts') ?? '')
    .split(',')
    .map(normalizeToken)
    .filter(Boolean)
);

const report = await loadVanityWorkspaceReport({
  includeInternal,
  packageResourcesPath,
});

if (report.missingMappings.length > 0 || report.duplicateReferenceCandidates.length > 0) {
  throw new Error(
    'Vanity mapping is not in a clean state. Run `pnpm run enterprise:vanity:check` first.'
  );
}

const selectedReferences = report.references.filter(reference => {
  if (!reference.primaryVanityToken) {
    return false;
  }
  if (requestedHosts.size === 0) {
    return true;
  }
  return requestedHosts.has(reference.primaryVanityToken);
});

if (selectedReferences.length === 0) {
  throw new Error('No workspace references matched the requested host filter.');
}

const createApiKey = async reference => {
  const response = await fetch(
    `${baseUrl.replace(/\/$/, '')}/system/package-resources/references/${encodeURIComponent(
      reference.workspaceId
    )}/api-keys`,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        name: `${apiKeyNamePrefix} (${reference.primaryVanityToken})`,
      }),
    }
  );

  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.success || !payload?.apiKey?.key) {
    throw new Error(
      `Failed to create API key for ${reference.workspaceKey}: ${
        payload?.error || response.statusText || `HTTP ${response.status}`
      }`
    );
  }

  return payload.apiKey;
};

const rows = [];
for (const reference of selectedReferences) {
  const apiKey = await createApiKey(reference);
  const url =
    `https://${reference.primaryVanityToken}.aglit.ai/remote-access` +
    `?deviceId=${encodeURIComponent(deviceId)}` +
    `&surface=new-chat&mode=chat&apiKey=${encodeURIComponent(apiKey.key)}`;

  rows.push({
    host: `${reference.primaryVanityToken}.aglit.ai`,
    workspaceKey: reference.workspaceKey,
    apiKeyName: apiKey.name,
    apiKeyId: apiKey.id,
    apiKey: apiKey.key,
    url,
  });
}

const csvLines = [
  ['host', 'workspaceKey', 'apiKeyName', 'apiKeyId', 'apiKey', 'url'],
  ...rows.map(row => [
    row.host,
    row.workspaceKey,
    row.apiKeyName,
    row.apiKeyId,
    row.apiKey,
    row.url,
  ]),
]
  .map(columns =>
    columns
      .map(value => `"${String(value ?? '').replaceAll('"', '""')}"`)
      .join(',')
  )
  .join('\n');

await fs.writeFile(outputPath, `${csvLines}\n`, 'utf8');

console.log(`Wrote ${rows.length} share link(s) to ${outputPath}`);
