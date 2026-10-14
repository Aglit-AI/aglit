/**
 * TypeScript port of WecoAI/aideml Agent.search_policy and its journal selection
 * semantics, revision 74d810f79db6e9e2d37e4465a6e84075333fe310 (MIT).
 * agent.py SHA256 d70b2bf42d4461a3e3822ccd02fd127076ea2fd654631f5c1b3997e45b3891e6
 * journal.py SHA256 6539cac937ef65af1ee6f05c6434ec66c2d3c268460c74f13eba4fa7bf9b6020
 * MIT License — Copyright (c) 2024 Weco AI Ltd
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 *
 * Domain adaptation: metric is independently accepted ORIGINAL criteria, not an
 * ML validation score. This module neither authenticates reviewers nor inspects
 * artifacts: the host must validate original producers/inspection receipts and
 * enforce holds, single ownership, capacity and nonrecursive execution leaves.
 */
export const AIDE_UPSTREAM_REVISION = '74d810f79db6e9e2d37e4465a6e84075333fe310';
export type AideSearchMode = 'draft' | 'debug' | 'improve';
export interface AideOriginalCriterion { id: string; descriptionSha256: string; }
export interface AideCriterionVerdict {
  id: string;
  descriptionSha256: string;
  passed: boolean;
  proofSha256?: string;
  inspectionReceipt?: string;
}
export interface AideExperimentReview {
  outcome: 'accepted' | 'rework' | 'blocked' | 'exhausted' | 'impossible';
  goalSha256: string;
  runId: string;
  sessionId: string;
  inspectionReceipt: string;
  criteria: AideCriterionVerdict[];
  feedback: string;
  disqualified: boolean;
  impossibilityProofReceipt?: string;
}
export interface AideExperimentRecord {
  id: string;
  parentNodeId: string | null;
  mode: AideSearchMode;
  hypothesis: string;
  taskId?: string;
  runId?: string;
  sessionId?: string;
  startedAt?: string;
  review?: AideExperimentReview;
  /** Host-verified failed generation; an unknown admission is NOT a failure. */
  generationError?: string;
}
export interface AideTaskJournal {
  rootTaskId: string;
  goalSha256: string;
  criteria: AideOriginalCriterion[];
  records: AideExperimentRecord[];
}
export interface AideSearchConfig {
  numDrafts: number;
  debugProbability: number;
  maxDebugDepth: number;
}
/** Persist these draws before an effect; selection never calls Math.random. */
export interface AideRandomChoice { debugRoll: number; choiceRoll: number; }
export type AideSearchDecision =
  | { mode: AideSearchMode; parentNodeId: string | null;
      reason: 'initial_draft' | 'debug_leaf' | 'no_good_nodes' | 'greedy_best'; random: AideRandomChoice }
  | { mode: 'wait'; parentNodeId: null; reason: 'unreviewed_record'; nodeId: string; random: AideRandomChoice };

const sha256 = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const requireValue = (condition: unknown, message: string): void => { if (!condition) throw new Error(message); };

/** Structural/provenance binding checks, not a substitute for native authorization. */
export function validateAideTaskJournal(journal: AideTaskJournal): void {
  requireValue(journal.rootTaskId?.trim() && sha256(journal.goalSha256), 'Original goal scope required');
  const criteria = new Map<string, AideOriginalCriterion>();
  for (const criterion of journal.criteria) {
    requireValue(criterion.id?.trim() && !criteria.has(criterion.id) && sha256(criterion.descriptionSha256), 'Unique original criteria required');
    criteria.set(criterion.id, criterion);
  }
  requireValue(criteria.size > 0, 'Original criteria required');
  const nodes = new Map<string, AideExperimentRecord>();
  for (const record of journal.records) {
    requireValue(record.id?.trim() && !nodes.has(record.id), 'Unique experiment identity required');
    requireValue(record.parentNodeId === null || nodes.has(record.parentNodeId), 'Parent must precede child');
    const parent = record.parentNodeId === null ? undefined : nodes.get(record.parentNodeId);
    const mode = !parent ? 'draft' : isBuggy(parent) ? 'debug' : 'improve';
    requireValue(record.mode === mode, 'Experiment mode must match reviewed parent');
    if (parent) requireValue(parent.review || parent.generationError, 'Unreviewed parent cannot be selected');
    requireValue(!(record.review && record.generationError), 'Generation failure cannot also claim review');
    if (record.review) {
      const review = record.review;
      requireValue(record.taskId && record.runId && record.sessionId && record.startedAt &&
        review.runId === record.runId && review.sessionId === record.sessionId &&
        review.goalSha256 === journal.goalSha256 && review.inspectionReceipt?.trim(), 'Review must bind original occurrence and goal');
      requireValue(['accepted', 'rework', 'blocked', 'exhausted', 'impossible'].includes(review.outcome) &&
        typeof review.disqualified === 'boolean', 'Invalid review outcome');
      requireValue(!review.disqualified || !['accepted', 'impossible'].includes(review.outcome), 'Disqualified evidence cannot establish success');
      const seen = new Set<string>();
      for (const verdict of review.criteria) {
        requireValue(!seen.has(verdict.id) && criteria.get(verdict.id)?.descriptionSha256 === verdict.descriptionSha256 &&
          typeof verdict.passed === 'boolean', 'Original criterion verdict mismatch');
        if (verdict.passed) requireValue(sha256(verdict.proofSha256) && verdict.inspectionReceipt?.trim(), 'Inspected original criterion proof required');
        seen.add(verdict.id);
      }
      if (review.outcome === 'accepted') requireValue(review.criteria.filter(v => v.passed).length === criteria.size, 'Whole goal acceptance remains unmet');
      if (review.outcome === 'impossible') requireValue(review.impossibilityProofReceipt?.trim(), 'Exhaustion is not impossibility');
    }
    nodes.set(record.id, record);
  }
}

const isBuggy = (record: AideExperimentRecord): boolean =>
  Boolean(record.generationError || record.review?.disqualified || record.review?.outcome === 'rework');
export const aideAcceptedCriterionCount = (record: AideExperimentRecord): number =>
  record.review && !record.review.disqualified ? record.review.criteria.filter(v => v.passed).length : 0;

/** Pinned selection, with caller-persisted randomness and stable first-best ties. */
export function selectAideSearchNode(
  journal: AideTaskJournal, config: AideSearchConfig, random: AideRandomChoice,
): AideSearchDecision {
  validateAideTaskJournal(journal);
  requireValue(Number.isInteger(config.numDrafts) && config.numDrafts >= 0 &&
    Number.isInteger(config.maxDebugDepth) && config.maxDebugDepth >= 0 &&
    Number.isFinite(config.debugProbability) && config.debugProbability >= 0 && config.debugProbability <= 1, 'Invalid search configuration');
  requireValue([random.debugRoll, random.choiceRoll].every(v => Number.isFinite(v) && v >= 0 && v < 1), 'Persisted random draws must be in [0,1)');
  const draws = { ...random };
  const pending = journal.records.find(record => !record.review && !record.generationError);
  if (pending) return { mode: 'wait', parentNodeId: null, reason: 'unreviewed_record', nodeId: pending.id, random: draws };
  const decision = (mode: AideSearchMode, parentNodeId: string | null, reason: Exclude<AideSearchDecision['reason'], 'unreviewed_record'>): AideSearchDecision =>
    ({ mode, parentNodeId, reason, random: draws });
  if (journal.records.filter(record => record.parentNodeId === null).length < config.numDrafts)
    return decision('draft', null, 'initial_draft');
  if (random.debugRoll < config.debugProbability) {
    const nodes = new Map(journal.records.map(record => [record.id, record]));
    const parentIds = new Set(journal.records.map(record => record.parentNodeId));
    const depth = (record: AideExperimentRecord): number => record.mode !== 'debug' ? 0 : 1 + depth(nodes.get(record.parentNodeId!)!);
    const eligible = journal.records.filter(record => isBuggy(record) && !parentIds.has(record.id) && depth(record) < config.maxDebugDepth);
    if (eligible.length) return decision('debug', eligible[Math.floor(random.choiceRoll * eligible.length)].id, 'debug_leaf');
  }
  const good = journal.records.filter(record => !isBuggy(record));
  if (!good.length) return decision('draft', null, 'no_good_nodes');
  const best = good.reduce((best, node) => aideAcceptedCriterionCount(node) > aideAcceptedCriterionCount(best) ? node : best);
  return decision('improve', best.id, 'greedy_best');
}
