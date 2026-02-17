export interface RecommendedSkill {
  title: string;
  description: string;
}

export interface SkillRecommendationActionSource {
  id?: string;
  name: string;
  displayName?: string;
  description?: string;
  content?: string;
  tags?: string[];
}

export interface SkillRecommendationSource {
  name: string;
  description?: string;
  content?: string;
  tags?: string[];
  website?: string;
  appId?: string;
  appDisplayName?: string;
  kind?: 'website' | 'app' | 'general';
  actions?: SkillRecommendationActionSource[];
}

const TOKEN_REGEX = /[a-z0-9]+/g;
const STOPWORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'how',
  'i',
  'in',
  'is',
  'it',
  'of',
  'on',
  'or',
  'that',
  'the',
  'this',
  'to',
  'use',
  'want',
  'with',
]);

const tokenize = (value: string): string[] =>
  (value.toLowerCase().match(TOKEN_REGEX) || []).filter(
    token => token.length > 2 || (token.length >= 2 && /\d/.test(token))
  );

type SkillSection = {
  title: string;
  body: string;
};

const parseSkillSections = (skillsText: string): SkillSection[] => {
  const text = (skillsText || '').trim();
  if (!text) return [];

  const lines = text.split(/\r?\n/);
  const sections: SkillSection[] = [];
  let currentTitle = 'General Skills';
  let currentBody: string[] = [];

  const flush = () => {
    const body = currentBody.join('\n').trim();
    if (body.length > 0) {
      sections.push({ title: currentTitle, body });
    }
  };

  for (const line of lines) {
    const headingMatch = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*$/);
    if (headingMatch) {
      flush();
      currentTitle = headingMatch[1].trim();
      currentBody = [];
      continue;
    }
    currentBody.push(line);
  }
  flush();

  if (sections.length === 0 && text.length > 0) {
    return [{ title: 'General Skills', body: text }];
  }
  return sections;
};

const compact = (value: string, max = 240): string => {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= max) return normalized;
  return `${normalized.slice(0, max - 3).trim()}...`;
};

const normalizeTags = (value: unknown): string[] => {
  if (!Array.isArray(value)) {
    return [];
  }
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') {
      continue;
    }
    const trimmed = entry.trim();
    if (!trimmed) {
      continue;
    }
    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    tags.push(trimmed);
  }
  return tags;
};

const compactWorkflow = (value: string, maxChars = 900, maxLines = 14): string => {
  const lines = value
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return '';
  }

  const limitedByLines = lines.slice(0, Math.max(1, maxLines));
  const built: string[] = [];
  let total = 0;
  for (const line of limitedByLines) {
    const nextTotal = total + line.length + (built.length > 0 ? 1 : 0);
    if (nextTotal > maxChars && built.length > 0) {
      break;
    }
    built.push(line);
    total = nextTotal;
  }

  if (built.length === 0) {
    const normalized = value.replace(/\s+/g, ' ').trim();
    if (normalized.length <= maxChars) {
      return normalized;
    }
    return `${normalized.slice(0, Math.max(1, maxChars - 3)).trim()}...`;
  }

  const truncated = built.length < lines.length;
  const output = built.join('\n');
  if (!truncated && output.length <= maxChars) {
    return output;
  }
  return `${output.slice(0, Math.max(1, maxChars - 3)).trim()}...`;
};

export function getRecommendedSkillsForQuery(
  skillsText: string | null | undefined,
  query: string | undefined,
  limit = 3
): RecommendedSkill[] {
  const normalizedQuery = (query || '').trim().toLowerCase();
  if (!normalizedQuery || !skillsText?.trim()) {
    return [];
  }

  const queryTokens = Array.from(
    new Set(tokenize(normalizedQuery).filter(token => !STOPWORDS.has(token)))
  );
  if (queryTokens.length === 0) {
    return [];
  }

  const sections = parseSkillSections(skillsText);
  if (sections.length === 0) {
    return [];
  }

  const scored = sections
    .map(section => {
      const titleLower = section.title.toLowerCase();
      const bodyLower = section.body.toLowerCase();
      let score = 0;
      for (const token of queryTokens) {
        if (titleLower.includes(token)) score += 8;
        if (bodyLower.includes(token)) score += 3;
      }
      if (titleLower.includes(normalizedQuery)) score += 12;
      if (bodyLower.includes(normalizedQuery)) score += 6;
      return { section, score };
    })
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, limit));

  return scored.map(({ section }) => ({
    title: section.title,
    description: compact(section.body),
  }));
}

export function getRecommendedSkillsForSources(
  sources: SkillRecommendationSource[] | null | undefined,
  query: string | undefined,
  limit = 3
): RecommendedSkill[] {
  const normalizedQuery = (query || '').trim().toLowerCase();
  if (!normalizedQuery || !Array.isArray(sources) || sources.length === 0) {
    return [];
  }

  const queryTokens = Array.from(
    new Set(tokenize(normalizedQuery).filter(token => !STOPWORDS.has(token)))
  );
  if (queryTokens.length === 0) {
    return [];
  }

  const candidates: Array<{ score: number; result: RecommendedSkill }> = [];

  for (const source of sources) {
    const title = (source.name || '').trim();
    if (!title) {
      continue;
    }
    const description = (source.description || '').trim();
    const content = (source.content || '').trim();
    const website = (source.website || '').trim();
    const appId = (source.appId || '').trim();
    const appDisplayName = (source.appDisplayName || '').trim();
    const kind = (source.kind || '').trim();
    const sourceTags = normalizeTags(source.tags);
    const sourceTagsLower = sourceTags.map(tag => tag.toLowerCase());
    const titleLower = title.toLowerCase();
    const descriptionLower = description.toLowerCase();
    const contentLower = content.toLowerCase();
    const websiteLower = website.toLowerCase();
    const appIdLower = appId.toLowerCase();
    const kindLower = kind.toLowerCase();

    let score = 0;
    for (const token of queryTokens) {
      if (titleLower.includes(token)) score += 8;
      if (descriptionLower.includes(token)) score += 4;
      if (contentLower.includes(token)) score += 2;
      if (websiteLower.includes(token)) score += 5;
      if (appIdLower.includes(token)) score += 4;
      if (kindLower.includes(token)) score += 2;
      if (sourceTagsLower.some(tag => tag.includes(token))) score += 5;
    }
    if (titleLower.includes(normalizedQuery)) score += 12;
    if (descriptionLower.includes(normalizedQuery)) score += 8;
    if (contentLower.includes(normalizedQuery)) score += 4;
    if (websiteLower.includes(normalizedQuery)) score += 8;
    if (sourceTagsLower.some(tag => tag.includes(normalizedQuery))) score += 8;

    if (score > 0) {
      const contextHints = [
        website ? `Website: ${website}` : '',
        appId ? `App: ${appDisplayName || appId}${appDisplayName ? ` (${appId})` : ''}` : '',
        sourceTags.length > 0 ? `Tags: ${sourceTags.join(', ')}` : '',
      ].filter(Boolean);
      const mergedText = [...contextHints, description, content].filter(Boolean).join('\n');
      candidates.push({
        score,
        result: {
          title,
          description: compactWorkflow(mergedText || title),
        },
      });
    }

    const actions = Array.isArray(source.actions) ? source.actions : [];
    for (const action of actions) {
      const actionName = (action?.name || '').trim();
      const actionDisplayName = (action?.displayName || '').trim() || actionName;
      if (!actionName) {
        continue;
      }
      const actionDescription = (action?.description || '').trim();
      const actionContent = (action?.content || '').trim();
      const actionTags = normalizeTags(action?.tags);
      const actionTagsLower = actionTags.map(tag => tag.toLowerCase());
      const actionNameLower = actionName.toLowerCase();
      const actionDescriptionLower = actionDescription.toLowerCase();
      const actionContentLower = actionContent.toLowerCase();

      let actionScore = 0;
      for (const token of queryTokens) {
        if (actionNameLower.includes(token)) actionScore += 14;
        if (actionDescriptionLower.includes(token)) actionScore += 8;
        if (actionContentLower.includes(token)) actionScore += 4;
        if (actionTagsLower.some(tag => tag.includes(token))) actionScore += 7;
      }
      if (actionNameLower.includes(normalizedQuery)) actionScore += 18;
      if (actionDescriptionLower.includes(normalizedQuery)) actionScore += 10;
      if (actionContentLower.includes(normalizedQuery)) actionScore += 6;
      if (actionTagsLower.some(tag => tag.includes(normalizedQuery))) actionScore += 10;

      if (actionScore <= 0) {
        continue;
      }

      const mergedActionText = [
        website ? `Website: ${website}` : '',
        appId ? `App: ${appDisplayName || appId}${appDisplayName ? ` (${appId})` : ''}` : '',
        actionTags.length > 0 ? `Action tags: ${actionTags.join(', ')}` : '',
        actionDescription,
        actionContent,
      ]
        .filter(Boolean)
        .join('\n');
      candidates.push({
        score: actionScore,
        result: {
          title: `${title} -> ${actionDisplayName} (${actionName})`,
          description: compactWorkflow(mergedActionText || actionName, 1200, 18),
        },
      });
    }
  }

  const deduped = new Map<string, { score: number; result: RecommendedSkill }>();
  for (const entry of candidates.sort((a, b) => b.score - a.score)) {
    const key = entry.result.title.toLowerCase();
    if (!deduped.has(key)) {
      deduped.set(key, entry);
    }
  }

  return Array.from(deduped.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(1, limit))
    .map(entry => entry.result);
}
