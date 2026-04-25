import { loadVanityWorkspaceReport } from './lib/enterprise-vanity-workspace-map.mjs';

const args = new Set(process.argv.slice(2));
const includeInternal = args.has('--include-aglit');
const strict = args.has('--strict');

const report = await loadVanityWorkspaceReport({ includeInternal });

console.log(`Package resources: ${report.packageResourcesPath}`);
console.log('');
console.log('Workspace Key | Workspace ID | Vanity Token(s)');
console.log('--- | --- | ---');
for (const reference of report.references) {
  console.log(
    `${reference.workspaceKey} | ${reference.workspaceId} | ${
      reference.vanityTokens.length > 0 ? reference.vanityTokens.join(', ') : '(missing)'
    }`
  );
}

const hasProblems =
  report.missingMappings.length > 0 ||
  (strict &&
    (report.duplicateReferenceCandidates.length > 0 || report.orphanedTokens.length > 0));

if (report.missingMappings.length > 0) {
  console.error('');
  console.error('Missing vanity mapping(s):');
  for (const reference of report.missingMappings) {
    console.error(`- ${reference.workspaceKey} (${reference.workspaceId})`);
  }
}

if (report.duplicateReferenceCandidates.length > 0) {
  const logger = strict ? console.error : console.warn;
  logger('');
  logger('Duplicate local reference candidates:');
  for (const reference of report.duplicateReferenceCandidates) {
    logger(
      `- ${reference.workspaceKey}: ${reference.candidateWorkspaceIds.join(', ')}`
    );
  }
}

if (report.orphanedTokens.length > 0) {
  const logger = strict ? console.error : console.warn;
  logger('');
  logger('Vanity token(s) pointing at unknown local references:');
  for (const entry of report.orphanedTokens) {
    logger(`- ${entry.token} -> ${entry.workspaceId}`);
  }
}

if (hasProblems) {
  process.exitCode = 1;
} else {
  console.log('');
  console.log(
    strict
      ? 'Vanity workspace mapping looks consistent.'
      : 'Vanity workspace mapping has no blocking gaps.'
  );
}
