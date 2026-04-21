const ENTERPRISE_AGENT_DISPLAY_NAMES_BY_ID: Record<string, string> = {
  'a16z-lucas-agent': 'Andre',
  'adobe-lucas-agent': 'Addy',
  'airbnb-lucas-agent': 'Abby',
  'amazon-lucas-agent': 'Amaz',
  'anthropic-lucas-agent': 'Anthy',
  'apple-lucas-agent': 'Appy',
  'capital-one-lucas-agent': 'Cappy',
  'cartesia-lucas-agent': 'Carty',
  'coinbase-lucas-agent': 'Coiny',
  'decagon-lucas-agent': 'Deca',
  'datadog-lucas-agent': 'Datty',
  'distill-lucas-agent': 'Disti',
  'figma-lucas-agent': 'Figgy',
  'github-lucas-agent': 'Gitty',
  'google-lucas-agent': 'Googy',
  'handshake-lucas-agent': 'Handy',
  'hubspot-lucas-agent': 'Hubsy',
  'intuitive-lucas-agent': 'Intui',
  'linear-lucas-agent': 'Liney',
  'linkedin-lucas-agent': 'Linky',
  'lucas-meridian-agent': 'Merdy',
  'meridian-lucas': 'Merdy',
  'meridian-lucas-agent': 'Merdy',
  'meshy-ai-lucas-agent': 'Meshy',
  'meta-lucas-agent': 'Meti',
  'microsoft-lucas-agent': 'Softy',
  'netic-lucas-agent': 'Netty',
  'netflix-lucas-agent': 'Flix',
  'nvidia-lucas-agent': 'Nivi',
  'notion-lucas-agent': 'Notey',
  'openai-lucas-agent': 'Opy',
  'pragma-lucas-agent': 'Praggy',
  'reddit-lucas-agent': 'Reddy',
  'salesforce-lucas-agent': 'Forcey',
  'scale-ai-lucas-agent': 'Scally',
  'slack-lucas-agent': 'Slacky',
  'stripe-lucas-agent': 'Stripy',
  'sutter-hill-ventures-lucas-agent': 'Sutter',
  'uber-lucas-agent': 'Uby',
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
    const displayName = ENTERPRISE_AGENT_DISPLAY_NAMES_BY_ID[candidate];
    if (displayName) {
      return displayName;
    }
  }

  return undefined;
}
