const ENTERPRISE_LUCAS_AGENT_PATTERNS = [/-lucas-agent$/, /-lucas$/, /^lucas-.+-agent$/] as const;

const IMPORTED_AGENT_ID_REGEX = /^import[^_]+_(.+)$/;

const buildLookupCandidates = (agentId: string): string[] => {
  const normalized = agentId.trim().toLowerCase();
  if (!normalized) {
    return [];
  }

  const candidates = new Set<string>([normalized]);
  const importedMatch = normalized.match(IMPORTED_AGENT_ID_REGEX);
  if (importedMatch?.[1]) {
    candidates.add(importedMatch[1]);
  }

  const legacyLucasPrefixMatch = normalized.match(/^lucas-(.+)-agent$/);
  if (legacyLucasPrefixMatch?.[1]) {
    candidates.add(`${legacyLucasPrefixMatch[1]}-lucas-agent`);
    candidates.add(`${legacyLucasPrefixMatch[1]}-lucas`);
  }

  return [...candidates];
};

export function resolveEnterpriseAgentDisplayName(
  agentId: string | null | undefined
): string | undefined {
  if (typeof agentId !== 'string') {
    return undefined;
  }

  for (const candidate of buildLookupCandidates(agentId)) {
    if (ENTERPRISE_LUCAS_AGENT_PATTERNS.some(pattern => pattern.test(candidate))) {
      return 'Lucas';
    }
  }

  return undefined;
}
