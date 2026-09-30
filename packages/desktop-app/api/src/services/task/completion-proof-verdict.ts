import type { CompletionProofVerdict } from './completion-proof-verifier';

export const boundContextText = (text: string, maxChars: number): string => {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  return normalized.length <= maxChars
    ? normalized
    : `${normalized.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
};

const readTexts = (value: unknown, depth = 0): string[] => {
  if (depth > 8) return [];
  if (typeof value === 'string') {
    const text = value.trim();
    return text ? [text] : [];
  }
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) {
    return value.flatMap(item => readTexts(item, depth + 1));
  }
  const record = value as Record<string, unknown>;
  return [
    'finalMessage',
    'lastAssistantMessage',
    'responseText',
    'text',
    'content',
    'response',
    'result',
    'structuredContent',
    '_meta',
    'metadata',
  ].flatMap(key => readTexts(record[key], depth + 1));
};

export const readText = (value: unknown): string | undefined => readTexts(value)[0];

export const formatActionableCompletionProofFollowUp = (
  verdict: CompletionProofVerdict,
  item?: { title: string; completionClaim: string }
): string | null => {
  const contradictions = verdict.incompleteEvidence?.map(item => item.trim()).filter(Boolean) ?? [];
  if (verdict.verdict !== 'fail' || !verdict.reason.trim() || !contradictions.length) return null;
  return [
    `${verdict.reviewer?.displayName ?? 'Completion check'} found unfinished work${item ? ` in “${item.title}”` : ''}: ${verdict.reason}`,
    ...(item ? [`Original completion claim: ${boundContextText(item.completionClaim, 500)}`] : []),
    '',
    ...contradictions.map(item => `- ${item}`),
    'Complete the remaining work and validate its actual result.',
  ].join('\n');
};

export const parseCompletionProofVerdict = (value: unknown): CompletionProofVerdict | null => {
  for (const text of readTexts(value)) {
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim();
    const objectText = fenced ?? text.match(/\{[\s\S]*\}/)?.[0];
    if (!objectText) continue;
    try {
      const parsed = JSON.parse(objectText) as Record<string, unknown>;
      if (!['pass', 'fail', 'inconclusive'].includes(String(parsed.verdict))) continue;
      const reason = typeof parsed.reason === 'string' ? parsed.reason.trim() : '';
      if (!reason) continue;
      const missingEvidence = Array.isArray(parsed.missingEvidence)
        ? parsed.missingEvidence
            .filter((item): item is string => typeof item === 'string')
            .map(item => item.trim())
            .filter(Boolean)
        : [];
      const incompleteEvidence = Array.isArray(parsed.incompleteEvidence)
        ? parsed.incompleteEvidence
            .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
            .map(item => item.trim())
        : [];
      // Legacy binary reviewers must never turn missing proof into a work interruption.
      const verdict =
        parsed.verdict === 'fail' && !incompleteEvidence.length
          ? 'inconclusive'
          : (parsed.verdict as 'pass' | 'fail' | 'inconclusive');
      return {
        verdict,
        reason,
        missingEvidence,
        incompleteEvidence,
        ...(typeof parsed.recoveryCandidateId === 'string'
          ? { recoveryCandidateId: parsed.recoveryCandidateId }
          : {}),
      };
    } catch {
      continue;
    }
  }
  return null;
};
