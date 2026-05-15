const ENTERPRISE_PRIMARY_AGENT_NAMES: Record<string, string> = {
  'a16z-lucas-agent': 'Andre',
  'adobe-lucas-agent': 'Addy',
  'airbnb-lucas-agent': 'Abby',
  'amazon-lucas-agent': 'Amaz',
  'apple-lucas-agent': 'Appy',
  'capital-one-lucas-agent': 'Cappy',
  'cartesia-lucas-agent': 'Carty',
  'coinbase-lucas-agent': 'Coiny',
  'datadog-lucas-agent': 'Datty',
  'decagon-lucas-agent': 'Deca',
  'distill-lucas-agent': 'Disti',
  'figma-lucas-agent': 'Figgy',
  'github-lucas-agent': 'Gitty',
  'google-lucas-agent': 'Googy',
  'handshake-lucas-agent': 'Handy',
  'hubspot-lucas-agent': 'Hubsy',
  'intuitive-lucas-agent': 'Intui',
  'linear-lucas-agent': 'Liney',
  'linkedin-lucas-agent': 'Linky',
  'meridian-lucas': 'Merdy',
  'meshy-ai-lucas-agent': 'Meshy',
  'meta-lucas-agent': 'Meti',
  'netflix-lucas-agent': 'Flix',
  'netic-lucas-agent': 'Netty',
  'notion-lucas-agent': 'Notey',
  'nvidia-lucas-agent': 'Nivi',
  'openai-lucas-agent': 'Opy',
  'pragma-lucas-agent': 'Praggy',
  'reddit-lucas-agent': 'Reddy',
  'salesforce-lucas-agent': 'Forcey',
  'scale-ai-lucas-agent': 'Scally',
  'slack-lucas-agent': 'Slacky',
  'sutter-hill-ventures-lucas-agent': 'Sutter',
  'uber-lucas-agent': 'Uby',
  'xai-lucas-agent': 'Xari',
  'yelp-lucas-agent': 'Yelly',
};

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

  const legacyPrefixMatch = normalized.match(/^lucas-(.+)-agent$/);
  if (legacyPrefixMatch?.[1]) {
    candidates.add(`${legacyPrefixMatch[1]}-lucas-agent`);
    candidates.add(`${legacyPrefixMatch[1]}-lucas`);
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
    const displayName = ENTERPRISE_PRIMARY_AGENT_NAMES[candidate];
    if (displayName) {
      return displayName;
    }
  }

  return undefined;
}
