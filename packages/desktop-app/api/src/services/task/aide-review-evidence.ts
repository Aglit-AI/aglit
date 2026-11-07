import { createHash } from 'node:crypto';
import { getLocalSessionDeviceId } from '@aglit-ai/runtime-api/node/conversations/session-config-utils';
import { PathManager } from '../../utils/path-manager';
import { assertCanonicalChatScope } from '@aglit-ai/runtime-api/node/conversations/canonical-chat-scope';
import { constants } from 'node:fs';
import { open, lstat } from 'node:fs/promises';
import path from 'node:path';
import type { SessionConversation, Task, TaskRunDetail, ToolExecutionRecord } from '@aglit-ai/types';
import type { AideExperimentReview } from './aide-search-policy';

export interface AideArtifactProof {
  producerExecutionId: string;
  reviewerExecutionId: string;
  artifactPath: string;
  artifactSha256: string;
}
export interface AideEvidenceReview {
  outcome: 'accepted' | 'rework' | 'blocked';
  goalSha256: string;
  feedback: string;
  criterionPassed: boolean;
  disqualified: boolean;
  proofs: AideArtifactProof[];
}
/** These records/roots must come from the authenticated backend, never reviewer JSON. */
export interface AideReviewOccurrence {
  task: Task;
  run: TaskRunDetail;
  employeeId: string;
  deviceId: string;
  artifactRoots: readonly string[];
}
type RecordValue = Record<string, unknown>;
const record = (value: unknown): RecordValue | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as RecordValue : null;
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const MAX_BYTES = 16 * 1024 * 1024;
const within = (file: string, root: string) => {
  const relative = path.relative(root, file);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};
const time = (value: unknown) => value instanceof Date ? value.getTime()
  : typeof value === 'string' ? Date.parse(value) : NaN;
function occurrence(scope: AideReviewOccurrence): { sessionId: string; start: number; end: number } {
  const run = scope.run as unknown as RecordValue;
  const task = scope.task as unknown as RecordValue;
  const sessionId = run.chatSessionId;
  const config = record(record(record(task.sequence)?.tool)?.config);
  const start = time(run.startedAt), end = time(run.finishedAt);
  if (!scope.deviceId || !scope.employeeId || run.taskId !== task.id || typeof run.id !== 'string' ||
      typeof sessionId !== 'string' || !sessionId || config?.employeeId !== scope.employeeId ||
      (task.latestRunChatSessionId !== undefined && task.latestRunChatSessionId !== sessionId) ||
      !Number.isFinite(start) || !Number.isFinite(end) || end < start ||
      !['succeeded', 'failed', 'cancelled'].includes(String(run.status))) {
    throw new Error('Review occurrence is not an authoritative terminal task run');
  }
  return { sessionId, start, end };
}
function exact(value: RecordValue, keys: readonly string[]) {
  if (Object.keys(value).length !== keys.length || keys.some(key => !(key in value)))
    throw new Error('Unexpected review fields');
}
function report(conversation: SessionConversation, window: ReturnType<typeof occurrence>): { review: AideEvidenceReview; timestamp: number } {
  const last = conversation.messages.filter(message => message.role === 'assistant' && !message.hidden &&
    (message.messageType === 'message' || message.finalized === true) &&
    time(message.timestamp) >= window.start && time(message.timestamp) <= window.end).at(-1);
  if (!last || Buffer.byteLength(last.content) > 32 * 1024) throw new Error('Missing bounded final review JSON');
  const parsed = record(JSON.parse(last.content));
  if (!parsed) throw new Error('Review must be a JSON object');
  exact(parsed, ['outcome', 'goalSha256', 'feedback', 'criterionPassed', 'disqualified', 'proofs']);
  if (!['accepted', 'rework', 'blocked'].includes(String(parsed.outcome)) ||
    typeof parsed.feedback !== 'string' || !parsed.feedback.trim() || parsed.feedback.length > 8000 ||
    typeof parsed.goalSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(parsed.goalSha256) ||
    typeof parsed.criterionPassed !== 'boolean' || typeof parsed.disqualified !== 'boolean' ||
    !Array.isArray(parsed.proofs) || parsed.proofs.length > 20) throw new Error('Invalid review report');
  const seen = new Set<string>();
  for (const candidate of parsed.proofs) {
    const proof = record(candidate);
    if (!proof) throw new Error('Invalid artifact proof');
    exact(proof, ['producerExecutionId', 'reviewerExecutionId', 'artifactPath', 'artifactSha256']);
    if (Object.values(proof).some(value => typeof value !== 'string' || !value || value.length > 4096) ||
      !/^[a-f0-9]{64}$/.test(String(proof.artifactSha256)) || !path.isAbsolute(String(proof.artifactPath)) ||
      seen.has(String(proof.artifactPath))) throw new Error('Invalid or duplicate artifact proof');
    seen.add(String(proof.artifactPath));
  }
  return { review: parsed as unknown as AideEvidenceReview, timestamp: time(last.timestamp) };
}
function execution(conversation: SessionConversation, id: string, scope: AideReviewOccurrence,
  window: ReturnType<typeof occurrence>): { original: RecordValue; response: RecordValue; args: RecordValue } {
  const matches = conversation.toolExecutions.filter(item => item.id === id);
  if (matches.length !== 1) throw new Error('Missing unique original tool execution');
  const item: ToolExecutionRecord = matches[0];
  const original = record(item.fullToolData), response = record(original?.response);
  const request = record(original?.request), args = record(request?.arguments);
  const metadata = record(original?.metadata), responseMeta = record(response?._meta);
  const completed = time(metadata?.completedAt ?? original?.timestamp);
  if (!original || !response || !args || item.isError || original.isError === true || response.isError === true ||
      (item.requiresApproval && item.approvalStatus !== 'approved') || item.approvalStatus === 'pending' || item.approvalStatus === 'rejected' ||
      metadata?.status !== 'completed' || metadata.isExecuting === true ||
      metadata.employeeId !== scope.employeeId || responseMeta?.sessionId !== window.sessionId ||
      request?.toolName !== item.toolName || !Number.isFinite(completed) ||
      completed < window.start || completed > window.end ||
      (responseMeta.executionId !== undefined && responseMeta.executionId !== id) ||
      (responseMeta.deviceId !== undefined && responseMeta.deviceId !== scope.deviceId))
    throw new Error('Original tool execution is not successful in this occurrence');
  return { original, response, args };
}
async function artifact(file: string, roots: readonly string[]): Promise<Buffer> {
  if (!path.isAbsolute(file) || path.normalize(file) !== file ||
      !roots.some(root => path.isAbsolute(root) && within(file, path.resolve(root))))
    throw new Error('Artifact is outside authoritative producer roots');
  const parsed = path.parse(file);
  let current = parsed.root;
  for (const part of file.slice(parsed.root.length).split(path.sep)) {
    current = path.join(current, part);
    if ((await lstat(current)).isSymbolicLink()) throw new Error('Symlink artifact is not reviewable');
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size > MAX_BYTES) throw new Error('Artifact exceeds review bound');
    // A concurrent writer must not turn the pre-stat size limit into an
    // unbounded allocation. Read at most the observed size plus one byte.
    const buffer = Buffer.allocUnsafe(before.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const bytes = buffer.subarray(0, offset);
    const after = await handle.stat();
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || bytes.length !== before.size)
      throw new Error('Artifact changed during review');
    return bytes;
  } finally { await handle.close(); }
}
/** Inspection is evidence, not authority. Caller already authenticated both original occurrences. */
export async function validateAideReviewEvidence(input: {
  originalGoal?: string;
  goalSha256?: string;
  producer: AideReviewOccurrence;
  reviewer: AideReviewOccurrence;
  history: { getConversationById(sessionId: string, employeeId?: string | null,
    options?: { includeMessages: boolean; includeToolExecutions: boolean; includeFullToolData: boolean;
      messageLimit: number; toolExecutionLimit: number }): Promise<SessionConversation | null> };
}): Promise<AideEvidenceReview> {
  const goalSha256 = input.goalSha256 ?? sha(input.originalGoal ?? '');
  const rejected = (feedback: string): AideEvidenceReview => ({ outcome: 'rework', goalSha256,
    feedback, criterionPassed: false, disqualified: false, proofs: [] });
  try {
    if (!/^[a-f0-9]{64}$/.test(goalSha256)) throw new Error('Invalid authoritative goal hash');
    const producer = occurrence(input.producer), reviewer = occurrence(input.reviewer);
    if (producer.sessionId === reviewer.sessionId || input.producer.run.id === input.reviewer.run.id ||
      input.reviewer.task.parentTaskId !== input.producer.task.id || reviewer.start < producer.end)
      throw new Error('Reviewer must be a separate subsequent child occurrence');
    const options = { includeMessages: true, includeToolExecutions: true, includeFullToolData: true,
      messageLimit: 100, toolExecutionLimit: 100 };
    const [production, review] = await Promise.all([
      input.history.getConversationById(producer.sessionId, input.producer.employeeId, options),
      input.history.getConversationById(reviewer.sessionId, input.reviewer.employeeId, options),
    ]);
    // The authenticated task occurrences supplied the canonical history keys.
    // Hydrated owner/task metadata can lag a migration and is not authority.
    // Original execution scope, approval, timing and artifact checks below
    // still determine whether an accepted review has valid evidence.
    if (!production || !review)
      throw new Error('Original task conversation is unavailable');
    const final = report(review, reviewer);
    const result = final.review;
    if (result.goalSha256 !== goalSha256) throw new Error('Review goal hash does not match original goal');
    if (result.outcome !== 'accepted') return result;
    if (!result.criterionPassed || result.disqualified || !result.proofs.length)
      throw new Error('Accepted review requires passed original criterion and evidence');
    for (const proof of result.proofs) {
      const produced = execution(production, proof.producerExecutionId, input.producer, producer);
      const inspected = execution(review, proof.reviewerExecutionId, input.reviewer, reviewer);
      const inspectedAt = time(record(inspected.original.metadata)?.completedAt ?? inspected.original.timestamp);
      const producedAt = time(record(produced.original.metadata)?.completedAt ?? produced.original.timestamp);
      if (inspectedAt > final.timestamp)
        throw new Error('Inspection occurred after the final review claim');
      const producerMeta = record(produced.response._meta), reviewerMeta = record(inspected.response._meta);
      if (record(produced.original.request)?.toolName !== 'p1_file' ||
        !['write', 'edit', 'apply_patch', 'view'].includes(String(produced.args.action)) ||
        producerMeta?.filePath !== proof.artifactPath ||
        record(inspected.original.request)?.toolName !== 'p1_file' || inspected.args.action !== 'view' ||
        inspected.args.file_path !== proof.artifactPath || reviewerMeta?.filePath !== proof.artifactPath)
        throw new Error('Unsupported producer or reviewer artifact inspection');
      const inspection = record(reviewerMeta?.inspectionReceipt);
      const productionReceipt = record(producerMeta?.inspectionReceipt);
      const verifiedReceipt = (value: RecordValue | null, executionId: string, sessionId: string, completedAt: number): boolean =>
        Boolean(value && value.version === 1 && value.toolExecutionId === executionId && value.sessionId === sessionId &&
          value.originalFilePath === proof.artifactPath && value.originalSha256 === proof.artifactSha256 &&
          typeof value.deliveredSha256 === 'string' && /^[a-f0-9]{64}$/.test(value.deliveredSha256) &&
          Number.isFinite(time(value.inspectedAt)) && time(value.inspectedAt) <= completedAt &&
          typeof value.originalBytes === 'number' && typeof value.deliveredBytes === 'number' &&
          ['inline-image', 'text'].includes(String(value.delivery)));
      if (!verifiedReceipt(inspection, proof.reviewerExecutionId, reviewer.sessionId, inspectedAt) ||
          !verifiedReceipt(productionReceipt, proof.producerExecutionId, producer.sessionId, producedAt))
        throw new Error('Missing original server-issued content inspection receipts');
      const bytes = await artifact(proof.artifactPath, input.producer.artifactRoots);
      const changed = await lstat(proof.artifactPath);
      if (changed.mtimeMs > producedAt || changed.mtimeMs > inspectedAt)
        throw new Error('Artifact changed after its original inspection');
      if (sha(bytes) !== proof.artifactSha256) throw new Error('Original artifact hash mismatch');
      if (/\.(png|jpe?g|webp|gif|bmp)$/i.test(proof.artifactPath) ||
          (typeof reviewerMeta.mimeType === 'string' && reviewerMeta.mimeType.startsWith('image/'))) {
        // Audit hydration deliberately strips base64. The trusted file provider
        // issues this receipt only after constructing the actual returned MCP
        // image block; resource links/text-only reads never issue inline-image.
        if (inspection?.delivery !== 'inline-image' ||
            typeof inspection.contentType !== 'string' || !inspection.contentType.startsWith('image/') ||
            typeof inspection.deliveredBytes !== 'number' || inspection.deliveredBytes <= 0 ||
            inspection.originalBytes !== bytes.length)
          throw new Error('Reviewer did not receive image pixels through the normal tool response');
      }
    }
    return result;
  } catch (error) {
    return rejected(error instanceof Error ? error.message : 'Review evidence unavailable');
  }
}

/** Provider-controller entry point. All identities originate in authenticated backend reads. */
export async function inspectAideReview(input: {
  goalSha256: string;
  criterionSha256: string;
  producerTask: Task;
  producerRun: TaskRunDetail;
  reviewerTask: Task;
  reviewerRun: TaskRunDetail;
  history: Parameters<typeof validateAideReviewEvidence>[0]['history'];
}): Promise<AideExperimentReview> {
  const agent = (task: Task): string => {
    const data = task as unknown as RecordValue;
    const config = record(record(record(data.sequence)?.tool)?.config);
    return typeof config?.employeeId === 'string' ? config.employeeId : '';
  };
  const session = (run: TaskRunDetail): string => {
    const data = run as unknown as RecordValue;
    return typeof data.chatSessionId === 'string' ? data.chatSessionId : '';
  };
  if (!/^[a-f0-9]{64}$/.test(input.criterionSha256)) throw new Error('Invalid authoritative criterion hash');
  const producerAgent = agent(input.producerTask), reviewerAgent = agent(input.reviewerTask);
  const options = { includeMessages: true, includeToolExecutions: true, includeFullToolData: true,
    messageLimit: 100, toolExecutionLimit: 100 };
  const producerSessionId = session(input.producerRun);
  const reviewerSessionId = session(input.reviewerRun);
  const [producerHistory, reviewerHistory] = await Promise.all([
    input.history.getConversationById(producerSessionId, producerAgent, options),
    input.history.getConversationById(reviewerSessionId, reviewerAgent, options),
  ]);
  // Reuse these same immutable read snapshots; do not mix two history generations.
  const cachedHistory = { getConversationById: async (id: string, employeeId?: string | null) =>
    id === producerSessionId && employeeId === producerAgent ? producerHistory :
      id === reviewerSessionId && employeeId === reviewerAgent ? reviewerHistory : null };
  const roots = producerHistory ? [producerHistory.sessionPath,
    ...(typeof producerHistory.sessionContext.project === 'string' && path.isAbsolute(producerHistory.sessionContext.project)
      ? [producerHistory.sessionContext.project] : [])] : [];
  if (producerHistory) {
    // session_write retains artifacts in the canonical global session directory.
    // Admit only this authenticated task's alias, never a model-supplied root.
    const userDataPath = PathManager.getUserDataPath();
    assertCanonicalChatScope({ userDataPath, sessionId: producerSessionId,
      authorizedEmployeeId: producerAgent, authorizedDeviceId: getLocalSessionDeviceId(),
      requiredTaskId: input.producerTask.id, requirePersistedScope: true });
    roots.push(path.join(userDataPath, 'sessions', producerSessionId));
  }
  const result = await validateAideReviewEvidence({ goalSha256: input.goalSha256, history: cachedHistory,
    producer: { task: input.producerTask, run: input.producerRun, employeeId: producerAgent,
      deviceId: producerHistory?.sessionContext.deviceId ?? '', artifactRoots: roots },
    reviewer: { task: input.reviewerTask, run: input.reviewerRun, employeeId: reviewerAgent,
      deviceId: reviewerHistory?.sessionContext.deviceId ?? '', artifactRoots: [] },
  });
  const inspected = result.outcome === 'accepted' && result.criterionPassed && !result.disqualified;
  const receipt = JSON.stringify({ version: 1, goalSha256: input.goalSha256,
    producerTaskId: input.producerTask.id, producerRunId: input.producerRun.id,
    producerSessionId: session(input.producerRun), reviewerTaskId: input.reviewerTask.id,
    reviewerRunId: input.reviewerRun.id, reviewerSessionId: session(input.reviewerRun),
    inspectedAt: new Date().toISOString(), verified: inspected, proofs: result.proofs });
  return { outcome: result.outcome, goalSha256: input.goalSha256,
    runId: input.producerRun.id, sessionId: session(input.producerRun),
    inspectionReceipt: receipt, feedback: result.feedback, disqualified: result.disqualified,
    criteria: [{ id: 'goal', descriptionSha256: input.criterionSha256, passed: inspected,
      ...(inspected ? { proofSha256: sha(JSON.stringify(result.proofs)), inspectionReceipt: receipt } : {}) }] };
}
