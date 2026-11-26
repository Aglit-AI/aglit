import type { SessionTodoItem, SessionTodoProof } from '@aglit-ai/types';

/** A rendered terminal snapshot is an image, but is still terminal evidence. */
export function completionProofRank(proof: SessionTodoProof): number {
  if (proof.toolName === 'p1_terminal' || /\/(?:terminals?\/|(?:proofs\/)?terminal[-_])/i.test(proof.assetUri ?? '')) return 3;
  if (/\/proofs\/tool-executions\//i.test(proof.assetUri ?? '')) return 2;
  if (/before[\s/.-]*(?:and[\s/.-]*)?after/i.test(proof.description ?? '')) return 1;
  return 0;
}

export function completionProofs(items: SessionTodoItem[]): SessionTodoProof[] {
  return items
    .filter(item => item.status === 'completed' && item.proof?.assetUri &&
      /^\/session-assets\/[^\s<>]+$/.test(item.proof.assetUri))
    .sort((left, right) => completionProofRank(left.proof!) - completionProofRank(right.proof!) ||
      (right.completedAt ?? '').localeCompare(left.completedAt ?? ''))
    .map(item => item.proof!)
    .filter((proof, index, proofs) => proofs.findIndex(other => other.assetUri === proof.assetUri) === index);
}

export function preferredCompletionProof(items: SessionTodoItem[]): SessionTodoProof | undefined {
  return completionProofs(items)[0];
}
