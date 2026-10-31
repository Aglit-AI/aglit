import { getApprovalIntentMatch } from './voice-approval-keywords';

export type ApprovalIntentAction = 'approve' | 'reject' | 'unknown';

export type ApprovalIntentClassification = {
  action: ApprovalIntentAction;
  confidence: 'high' | 'medium' | 'low';
  source: 'regex' | 'fallback';
  reason?: string;
};

/** Classify explicit approval phrases; ambiguous replies never grant approval. */
export function classifyApprovalIntent(options: {
  message: string;
  language?: string;
}): ApprovalIntentClassification {
  const message = String(options.message || '').trim();
  if (!message) {
    return { action: 'unknown', confidence: 'low', source: 'fallback', reason: 'No actionable approval intent' };
  }
  const match = getApprovalIntentMatch(message, options.language);
  if (match.approve && !match.reject) {
    return { action: 'approve', confidence: 'high', source: 'regex' };
  }
  if (match.reject && !match.approve) {
    return { action: 'reject', confidence: 'high', source: 'regex', reason: message };
  }
  return { action: 'reject', confidence: 'low', source: 'fallback', reason: message };
}
