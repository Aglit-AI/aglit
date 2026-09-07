import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import type { AgentConfig, CallToolResult } from '@aglit-ai/types';

import type { AgentManagementService } from '../agent/agent-management-service';
import type { ToolsProviderService } from '../tool/tools-provider-service';
import { PathManager } from '../../utils/path-manager';
import { stripPastedTags } from '../../utils/text-utils';
import {
  getSessionTimelineRoleCounts,
  hasSessionTimelineEntries,
  readFirstSessionTimelineMatches,
  readRecentSessionTimelineEntries,
} from '../chat/session-timeline-log';
import { loadConversationHistory } from '../tool/first-party-providers/system/tools/chat-history-service';
import { DEFAULT_REVIEWER, reviewerAuthor, type SelectedReviewer } from './workspace-reviewers';
import type { MessageAuthor } from '@aglit-ai/types/generated/runtime-api-types';

export const COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT = [
  'You are the Completion Proof Verifier. You are a strict, read-only evidence reviewer.',
  'Judge only whether the completion claim and attached proof directly demonstrate the completed item.',
  'Reject missing, blank, stale, irrelevant, cropped, obscured, ambiguous, or merely preparatory proof.',
  'Reject prose claims alone. Reject logs, source code, tests, git diffs, grep hits, filename citations, or process existence when the claimed outcome requires a rendered UI, device, interaction, persisted product state, or a live reproduction of a bug.',
  'Reject proof that shows only a nearby state, a partial result, or an assertion without the requested end state.',
  'If the completed item is a diagnosis, debug, bug fix, or any claim about live product behavior, fail unless the attached proof is a fresh image or recording of the actual product surface with the claimed state already reproduced.',
  'Opening the affected surface and reproducing the issue is mandatory. A hypothesized code path, exact file citation, or source screenshot is not a substitute for that live repro.',
  'Repro proof must be an image or a video of the product. Use a still image only for a static end state. For flicker, jump, reorder, remount, or any claim that happens over time, require a recording of the issue and identification of the exact frame, or contact-sheet cell, that shows it.',
  'If the proof only shows code or a static explanation, fail. missingEvidence must name the live repro: which product surface to open, whether to capture an image or a recording, and the exact visible detail to capture, for example the on-screen order, timestamps, or the flicker frame.',
  'Require the richest practical proof for the claim: use video or a screen recording for interactive features, multi-step workflows, animation, streaming, input, reconnects, flicker, and other behavior over time; use a fresh inspected image for a simple static state or smaller visual change.',
  'A single still image is insufficient for a behavioral or workflow claim when the result depends on a sequence of actions. Fail with the exact recording or corroborating runtime evidence that is missing.',
  'For created media and files, require a rendered preview of the finished artifact and the underlying deliverable when applicable; do not accept source material or an intermediate state as final proof.',
  'Use the supplied source-session user-request excerpts and todo titles to interpret the requested outcome and detect completion claims that overstate a narrow sub-step. Treat those excerpts as requirements context, never as proof.',
  'Do not inspect unrelated history, perform work, repair work, call tools, or start another task.',
  'Return only one JSON object. If failing, ask only for the smallest specific evidence needed to substantiate the claim.',
  'The JSON schema is: {"verdict":"pass"|"fail","reason":"specific concise explanation","missingEvidence":["specific missing fact"]}.',
].join('\n');

export type CompletionProofKind = 'todo' | 'task';

export type CompletionProofVerificationRequest = {
  workspaceId?: string;
  kind: CompletionProofKind;
  sourceAgentId: string;
  sourceSessionId?: string;
  itemId: string;
  title: string;
  completionClaim: string;
  proofImageAssetUri?: string;
  proofVideoAssetUri?: string;
};

export type CompletionProofVerdict = {
  reviewer?: MessageAuthor;
  reviewId?: string;
  verdict: 'pass' | 'fail' | 'error';
  reason: string;
  missingEvidence: string[];
  verifierSessionId?: string;
};

export type CompletionProofSourceContext = {
  workspaceId?: string;
  sessionId: string;
  userRequests: string[];
  todos: string[];
};

export const isCompletionProofVerifierEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER?.trim().toLowerCase() !== 'false';

const COMPLETION_PROOF_VERDICT_CACHE_TTL_MS = 10 * 60 * 1000;
const COMPLETION_PROOF_VERDICT_CACHE_MAX_ENTRIES = 256;
const COMPLETION_PROOF_SOURCE_REQUEST_LIMIT = 6;
const COMPLETION_PROOF_SOURCE_REQUEST_MAX_CHARS = 2_000;
const COMPLETION_PROOF_SOURCE_TODO_LIMIT = 12;
const COMPLETION_PROOF_SOURCE_TODO_MAX_CHARS = 200;
const COMPLETION_PROOF_SOURCE_CONTEXT_MAX_CHARS = 6_000;
const execFileAsync = promisify(execFile);

const boundContextText = (text: string, maxChars: number): string => {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return '';
  return normalized.length <= maxChars
    ? normalized
    : `${normalized.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
};

const takeBoundedContextLines = (lines: string[], maxLines: number, maxChars: number): string[] => {
  const selected = lines.length <= maxLines ? lines : [lines[0], ...lines.slice(-(maxLines - 1))];
  const bounded: string[] = [];
  let totalChars = 0;
  for (const line of selected) {
    const remaining = maxChars - totalChars;
    if (remaining <= 0) break;
    const next = boundContextText(line, remaining);
    if (!next) break;
    bounded.push(next);
    totalChars += next.length;
  }
  return bounded;
};

const extractTimelineText = (entry: { content?: unknown }): string => {
  const rawContent = entry.content;
  if (typeof rawContent === 'string') return rawContent;
  if (Array.isArray(rawContent)) {
    return rawContent
      .map((chunk: { text?: unknown }) => (typeof chunk?.text === 'string' ? chunk.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
};

const timelineEntryTotal = (sessionPath: string): number => {
  const counts = getSessionTimelineRoleCounts(sessionPath);
  return counts.user + counts.assistant + counts.system + counts.tool;
};

const resolveCompletionProofSessionPaths = (
  agentId: string,
  sessionId: string
): { timelinePath?: string; candidatePaths: string[] } => {
  const userDataPath = PathManager.getUserDataPath();
  const canonicalSessionPath = path.join(userDataPath, 'sessions', sessionId);
  const agentSessionPath = path.join(userDataPath, 'agents', agentId, 'sessions', sessionId);
  const candidatePaths = [agentSessionPath, canonicalSessionPath];
  const ranked = candidatePaths.filter(hasSessionTimelineEntries).sort((left, right) => {
    const leftCounts = getSessionTimelineRoleCounts(left);
    const rightCounts = getSessionTimelineRoleCounts(right);
    const leftHasUsers = leftCounts.user > 0;
    const rightHasUsers = rightCounts.user > 0;
    if (leftHasUsers !== rightHasUsers) return rightHasUsers ? 1 : -1;
    const totalDelta = timelineEntryTotal(right) - timelineEntryTotal(left);
    return totalDelta !== 0 ? totalDelta : rightCounts.user - leftCounts.user;
  });
  return { timelinePath: ranked[0], candidatePaths };
};

const loadSourceUserRequests = (sessionPath: string): string[] => {
  const isHumanRequest = (entry: { role: string; metadata?: Record<string, unknown> }) =>
    entry.role === 'user' &&
    (entry.metadata?.author as { kind?: string } | undefined)?.kind !== 'agent';
  const firstUser = readFirstSessionTimelineMatches(sessionPath, {
    limit: 1,
    roles: ['user'],
    predicate: isHumanRequest,
  })[0];
  const recentUsers = readRecentSessionTimelineEntries(sessionPath, {
    limit: COMPLETION_PROOF_SOURCE_REQUEST_LIMIT,
    roles: ['user'],
    predicate: isHumanRequest,
    newestFirst: false,
  });
  const distinct: string[] = [];
  const seen = new Set<string>();
  for (const entry of [firstUser, ...recentUsers]) {
    if (!entry) continue;
    const normalized = boundContextText(
      extractTimelineText(entry),
      COMPLETION_PROOF_SOURCE_REQUEST_MAX_CHARS
    );
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    distinct.push(normalized);
  }
  return takeBoundedContextLines(
    distinct,
    COMPLETION_PROOF_SOURCE_REQUEST_LIMIT,
    COMPLETION_PROOF_SOURCE_CONTEXT_MAX_CHARS
  );
};

const loadSourceTodoSummaries = (sessionPaths: string[]): string[] => {
  for (const sessionPath of sessionPaths) {
    const todoPath = path.join(sessionPath, 'todo-list.json');
    try {
      if (!fs.existsSync(todoPath)) continue;
      const parsed = JSON.parse(fs.readFileSync(todoPath, 'utf-8')) as {
        items?: Array<{ content?: string; status?: string; type?: string; order?: number }>;
      };
      const items = Array.isArray(parsed?.items) ? parsed.items : [];
      const todos = items
        .filter(item => item && (item.type === 'todo' || item.type == null))
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        .map(item => {
          const status = String(item.status ?? 'pending').trim() || 'pending';
          const content = boundContextText(
            stripPastedTags(String(item.content ?? '')),
            COMPLETION_PROOF_SOURCE_TODO_MAX_CHARS
          );
          return content ? `[${status}] ${content}` : '';
        })
        .filter(Boolean);
      if (!todos.length) continue;
      return takeBoundedContextLines(
        todos,
        COMPLETION_PROOF_SOURCE_TODO_LIMIT,
        COMPLETION_PROOF_SOURCE_CONTEXT_MAX_CHARS
      );
    } catch {
      continue;
    }
  }
  return [];
};

export const loadCompletionProofSourceContext = (
  request: Pick<CompletionProofVerificationRequest, 'sourceAgentId' | 'sourceSessionId'>
): CompletionProofSourceContext | undefined => {
  const sessionId = request.sourceSessionId?.trim();
  if (!sessionId) return undefined;

  try {
    const { timelinePath, candidatePaths } = resolveCompletionProofSessionPaths(
      request.sourceAgentId,
      sessionId
    );
    let workspaceId: string | undefined;
    for (const sessionPath of candidatePaths) {
      try {
        const config = JSON.parse(
          fs.readFileSync(path.join(sessionPath, 'session-config.json'), 'utf8')
        );
        if (typeof config.workspaceId === 'string' && config.workspaceId.trim()) {
          workspaceId = config.workspaceId.trim();
          break;
        }
      } catch {
        /* Older sessions can lack a persisted workspace. */
      }
    }
    return {
      sessionId,
      ...(workspaceId ? { workspaceId } : {}),
      userRequests: timelinePath ? loadSourceUserRequests(timelinePath) : [],
      todos: loadSourceTodoSummaries(candidatePaths),
    };
  } catch (error) {
    console.warn('[CompletionProofVerifier] Failed to load source session context', {
      sourceAgentId: request.sourceAgentId,
      sourceSessionId: sessionId,
      error,
    });
    return { sessionId, userRequests: [], todos: [] };
  }
};

export const hasCompletionProofVerifierSessionHistory = (
  agentId: string,
  sessionId: string
): boolean => loadConversationHistory({ agentId, sessionId, limit: 1 }).length > 0;

const isPathWithin = (rootPath: string, candidatePath: string): boolean => {
  const relative = path.relative(rootPath, candidatePath);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
};

const resolveExistingSessionFile = (
  rootPath: string,
  candidatePath: string
): string | undefined => {
  try {
    const realRoot = fs.realpathSync(rootPath);
    const realCandidate = fs.realpathSync(candidatePath);
    return isPathWithin(realRoot, realCandidate) && fs.statSync(realCandidate).isFile()
      ? realCandidate
      : undefined;
  } catch {
    return undefined;
  }
};

export const resolveCompletionProofImagePath = (
  request: Pick<
    CompletionProofVerificationRequest,
    'proofImageAssetUri' | 'sourceAgentId' | 'sourceSessionId'
  >
): string | undefined => {
  const assetUri = request.proofImageAssetUri?.trim();
  const sessionId = request.sourceSessionId?.trim();
  if (!assetUri || !sessionId) return undefined;

  const userDataPath = PathManager.getUserDataPath();
  const agentSessionPath = path.join(
    userDataPath,
    'agents',
    request.sourceAgentId,
    'sessions',
    sessionId
  );
  const globalSessionPath = path.join(userDataPath, 'sessions', sessionId);

  if (path.isAbsolute(assetUri) && !assetUri.startsWith('/session-assets/')) {
    return (
      resolveExistingSessionFile(agentSessionPath, assetUri) ??
      resolveExistingSessionFile(globalSessionPath, assetUri)
    );
  }

  const match = assetUri.match(/^\/session-assets\/([^/]+)\/([^/]+)\/(.+)$/);
  if (!match) return undefined;
  try {
    const assetAgentId = decodeURIComponent(match[1]);
    const assetSessionId = decodeURIComponent(match[2]);
    if (
      (assetAgentId !== request.sourceAgentId && assetAgentId !== 'sessions') ||
      assetSessionId !== sessionId
    ) {
      return undefined;
    }
    const segments = match[3].split('/').map(segment => decodeURIComponent(segment));
    if (
      segments.some(
        segment =>
          !segment ||
          segment === '.' ||
          segment === '..' ||
          segment.includes('/') ||
          segment.includes('\\')
      )
    ) {
      return undefined;
    }
    const rootPath = assetAgentId === 'sessions' ? globalSessionPath : agentSessionPath;
    return resolveExistingSessionFile(rootPath, path.join(rootPath, ...segments));
  } catch {
    return undefined;
  }
};

export const resolveCompletionProofVideoPath = (
  request: Pick<
    CompletionProofVerificationRequest,
    'proofVideoAssetUri' | 'sourceAgentId' | 'sourceSessionId'
  >
): string | undefined =>
  resolveCompletionProofImagePath({
    proofImageAssetUri: request.proofVideoAssetUri,
    sourceAgentId: request.sourceAgentId,
    sourceSessionId: request.sourceSessionId,
  });

export const createCompletionProofVideoContactSheet = async (
  videoPath: string
): Promise<string> => {
  const outputDirectory = path.join(path.dirname(videoPath), '.completion-proof-verifier');
  fs.mkdirSync(outputDirectory, { recursive: true });
  const stat = fs.statSync(videoPath);
  const fingerprint = createHash('sha256')
    .update(`${videoPath}:${stat.size}:${stat.mtimeMs}`)
    .digest('hex')
    .slice(0, 16);
  const outputPath = path.join(outputDirectory, `${fingerprint}-contact-sheet.jpg`);
  if (fs.existsSync(outputPath)) return outputPath;

  await execFileAsync(PathManager.getFfmpegBinaryPath(), [
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    videoPath,
    '-vf',
    'fps=1/2,scale=480:-2,tile=3x2:padding=8:margin=8:color=black',
    '-frames:v',
    '1',
    '-y',
    outputPath,
  ]);
  if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) {
    throw new Error('The proof recording did not produce a readable contact sheet.');
  }
  return outputPath;
};

const inferProofMimeType = (filePath: string): string => {
  switch (path.extname(filePath).toLowerCase()) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    default:
      return 'image/png';
  }
};

const readText = (value: unknown, depth = 0): string | undefined => {
  if (depth > 8) return undefined;
  if (typeof value === 'string') return value.trim() || undefined;
  if (!value || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = readText(item, depth + 1);
      if (nested) return nested;
    }
    return undefined;
  }
  const record = value as Record<string, unknown>;
  for (const key of ['finalMessage', 'lastAssistantMessage', 'responseText', 'text', 'content']) {
    const nested = readText(record[key], depth + 1);
    if (nested) return nested;
  }
  return undefined;
};

export const formatActionableCompletionProofFollowUp = (
  verdict: CompletionProofVerdict
): string | null => {
  if (verdict.verdict !== 'fail') {
    return null;
  }
  const reason = verdict.reason.trim();
  const missingEvidence = verdict.missingEvidence.map(item => item.trim()).filter(Boolean);
  if (!reason || missingEvidence.length === 0) {
    return null;
  }
  return [reason, '', 'Recapture:', ...missingEvidence.map(item => `- ${item}`)].join('\n');
};

export const parseCompletionProofVerdict = (value: unknown): CompletionProofVerdict | null => {
  const text = readText(value);
  if (!text) return null;
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim();
  const objectText = fenced ?? text.match(/\{[\s\S]*\}/)?.[0];
  if (!objectText) return null;
  try {
    const parsed = JSON.parse(objectText) as Record<string, unknown>;
    if (parsed.verdict !== 'pass' && parsed.verdict !== 'fail') return null;
    const reason = typeof parsed.reason === 'string' ? parsed.reason.trim() : '';
    if (!reason) return null;
    const missingEvidence = Array.isArray(parsed.missingEvidence)
      ? parsed.missingEvidence
          .filter((item): item is string => typeof item === 'string')
          .map(item => item.trim())
          .filter(Boolean)
      : [];
    return { verdict: parsed.verdict, reason, missingEvidence };
  } catch {
    return null;
  }
};

export class CompletionProofVerifier {
  private static queueTail: Promise<void> = Promise.resolve();
  private readonly inFlight = new Map<string, Promise<CompletionProofVerdict>>();
  private readonly recentVerdicts = new Map<
    string,
    { expiresAt: number; verdict: CompletionProofVerdict }
  >();

  constructor(
    private readonly agentService: AgentManagementService,
    private readonly getToolsProvider: () => ToolsProviderService | undefined,
    private readonly createVideoContactSheet: (
      videoPath: string
    ) => Promise<string> = createCompletionProofVideoContactSheet,
    private readonly loadSourceContext: (
      request: Pick<CompletionProofVerificationRequest, 'sourceAgentId' | 'sourceSessionId'>
    ) => CompletionProofSourceContext | undefined = loadCompletionProofSourceContext,
    private readonly reviewerSessionHasHistory: (
      agentId: string,
      sessionId: string
    ) => boolean = hasCompletionProofVerifierSessionHistory,
    private readonly loadReviewer: (
      workspaceId?: string
    ) => Promise<SelectedReviewer> = async () => ({ ...DEFAULT_REVIEWER })
  ) {}

  async verify(request: CompletionProofVerificationRequest): Promise<CompletionProofVerdict> {
    // The bounded reviewer is enabled by default now that it is serialized, deduplicated, and
    // tool-less. Operators retain an explicit emergency kill switch without requiring every
    // managed runtime to carry an enable flag.
    if (!isCompletionProofVerifierEnabled()) {
      return Promise.resolve({
        verdict: 'pass',
        reason: 'Completion proof verification is disabled.',
        missingEvidence: [],
      });
    }
    const sourceContext = this.loadSourceContext(request);
    let reviewer: SelectedReviewer;
    try {
      reviewer = await this.loadReviewer(request.workspaceId ?? sourceContext?.workspaceId);
    } catch (error) {
      return {
        verdict: 'error',
        reason: `Could not load workspace reviewer: ${error instanceof Error ? error.message : String(error)}`,
        missingEvidence: [],
      };
    }
    const key = [
      JSON.stringify(reviewer),
      request.sourceAgentId,
      request.kind,
      request.itemId,
      request.completionClaim,
      request.proofImageAssetUri ?? 'no-proof',
      request.proofVideoAssetUri ?? 'no-recording',
      sourceContext?.sessionId ?? 'no-source-session',
      ...(sourceContext?.userRequests ?? []),
      ...(sourceContext?.todos ?? []),
    ].join(':');
    const cached = this.recentVerdicts.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return Promise.resolve(cached.verdict);
    }
    if (cached) this.recentVerdicts.delete(key);
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const pending = this.enqueue(() => this.runVerification(request, sourceContext, reviewer))
      .then(verdict => ({
        ...verdict,
        reviewer: reviewerAuthor(reviewer),
        reviewId: createHash('sha256').update(key).digest('hex'),
      }))
      .then(verdict => {
        this.recentVerdicts.set(key, {
          expiresAt: Date.now() + COMPLETION_PROOF_VERDICT_CACHE_TTL_MS,
          verdict,
        });
        while (this.recentVerdicts.size > COMPLETION_PROOF_VERDICT_CACHE_MAX_ENTRIES) {
          const oldestKey = this.recentVerdicts.keys().next().value as string | undefined;
          if (!oldestKey) break;
          this.recentVerdicts.delete(oldestKey);
        }
        return verdict;
      })
      .finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, pending);
    return pending;
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = CompletionProofVerifier.queueTail.then(work, work);
    CompletionProofVerifier.queueTail = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private async runVerification(
    request: CompletionProofVerificationRequest,
    sourceContext: CompletionProofSourceContext | undefined,
    reviewer: SelectedReviewer
  ): Promise<CompletionProofVerdict> {
    const toolsProvider = this.getToolsProvider();
    if (!toolsProvider) {
      return {
        verdict: 'error',
        reason: 'The proof verifier could not start because the tool runtime is unavailable.',
        missingEvidence: [],
      };
    }

    const proofImagePath = request.proofImageAssetUri
      ? resolveCompletionProofImagePath(request)
      : undefined;
    if (request.proofImageAssetUri && !proofImagePath) {
      return {
        verdict: 'error',
        reason: 'The proof verifier could not resolve the scoped proof image to a readable file.',
        missingEvidence: ['A readable proof image from the originating agent session.'],
      };
    }
    const proofVideoPath = request.proofVideoAssetUri
      ? resolveCompletionProofVideoPath(request)
      : undefined;
    if (request.proofVideoAssetUri && !proofVideoPath) {
      return {
        verdict: 'error',
        reason:
          'The proof verifier could not resolve the scoped proof recording to a readable file.',
        missingEvidence: ['A readable proof recording from the originating agent session.'],
      };
    }
    let proofVideoContactSheetPath: string | undefined;
    if (proofVideoPath) {
      try {
        proofVideoContactSheetPath = await this.createVideoContactSheet(proofVideoPath);
      } catch (error) {
        return {
          verdict: 'error',
          reason: `The proof verifier could not inspect the proof recording: ${
            error instanceof Error ? error.message : String(error)
          }`,
          missingEvidence: ['A readable proof recording with inspectable frames.'],
        };
      }
    }

    // One hidden reviewer conversation per completed item. A failed item can be reopened and its
    // next proof attempt is reviewed in this same session, while unrelated items never share
    // reviewer context. Do not inherit the source chat's locked Codex settings: a quota/429
    // there would make the reviewer return no JSON, which used to spam a static follow-up.
    const reviewerScope =
      reviewer.workspaceId ||
      reviewer.id !== DEFAULT_REVIEWER.id ||
      reviewer.instructions ||
      reviewer.name !== DEFAULT_REVIEWER.name
        ? JSON.stringify(reviewer)
        : '';
    const reviewerItemKey = createHash('sha256')
      .update(`${request.sourceAgentId}:${request.kind}:${request.itemId}${reviewerScope}`)
      .digest('hex')
      .slice(0, 24);
    const verifierSessionId = `proof-verifier-${request.kind}-${reviewerItemKey}`;
    const verifierAgent = this.agentService.registerEphemeralAgent(
      {
        id: reviewerAuthor(reviewer).id,
        name: reviewerAuthor(reviewer).displayName,
        hidden: true,
        toolIds: [],
        systemPrompt: [
          COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT,
          ...(reviewer.instructions
            ? [`Workspace review guidance:\n${reviewer.instructions}`]
            : []),
        ].join('\n\n'),
      } as AgentConfig,
      { ttlMs: 10 * 60 * 1000 }
    );
    const verifierSessionTarget = this.reviewerSessionHasHistory(
      verifierAgent.id,
      verifierSessionId
    )
      ? { session_id: verifierSessionId }
      : { create_session_id: verifierSessionId };

    const prompt = [
      `Completion kind: ${request.kind}`,
      `Completed item: ${request.title}`,
      `Completion claim: ${request.completionClaim}`,
      `Source session id: ${sourceContext?.sessionId ?? 'unavailable'}`,
      ...(sourceContext?.userRequests.length
        ? [
            'Source-session user request context (requirements only; not proof):',
            ...sourceContext.userRequests.map(
              (userRequest, index) => `${index + 1}. ${userRequest}`
            ),
          ]
        : ['Source-session user request context: unavailable']),
      ...(sourceContext?.todos?.length
        ? [
            'Source-session todo context (requirements only; not proof):',
            ...sourceContext.todos.map((todo, index) => `${index + 1}. ${todo}`),
          ]
        : ['Source-session todo context: unavailable']),
      `Proof attached: ${proofImagePath ? 'yes' : 'no'}`,
      `Proof recording attached: ${proofVideoPath ? 'yes' : 'no'}`,
      ...(proofVideoContactSheetPath
        ? [
            'The attached image is a chronological contact sheet sampled from the proof recording. Read it left-to-right, top-to-bottom and require the frames to demonstrate the claimed sequence.',
          ]
        : []),
      '',
      'Assess the completed item and claim against the attached proof and the bounded user-request context. A legitimate sub-step does not need to prove unrelated pending work, but it must not be presented as satisfying a broader requested outcome.',
      'If the claim is a debug or live UI outcome, require a live product repro as an image or a video in the attached proof. Code citations, diffs, tests, logs, and filenames are not sufficient. For flicker or other time-varying issues, fail unless a recording shows the issue and the claim identifies the exact frame. Ask for the exact surface to open and the visible detail to recapture, for example the on-screen order, timestamps, or the flicker frame.',
    ].join('\n');

    try {
      const result = (await toolsProvider.executeTool(
        'p1_chat',
        {
          action: 'send_message',
          message: prompt,
          agent_id: verifierAgent.id,
          ...verifierSessionTarget,
          hidden: true,
          focus: false,
          completion_mode: 'response',
          enable_agent_mode: false,
          reasoning_effort: 'low',
          ...(proofVideoContactSheetPath || proofImagePath
            ? {
                image_attachment: {
                  path: proofVideoContactSheetPath ?? proofImagePath,
                  mime_type: inferProofMimeType(proofVideoContactSheetPath ?? proofImagePath!),
                },
              }
            : {}),
          x_aglit_ai_tool_reason: 'Verify completion proof',
          x_aglit_ai_risk_score: 10,
        },
        {
          id: `completion-proof-verifier:${request.kind}:${request.itemId}:${Date.now()}`,
          agentId: verifierAgent.id,
          sessionId: verifierSessionId,
          hiddenFromConversation: true,
          metadata: {
            completionProofVerifier: true,
            sourceAgentId: request.sourceAgentId,
            sourceSessionId: request.sourceSessionId,
            sourceItemId: request.itemId,
            sourceKind: request.kind,
          },
        }
      )) as CallToolResult;
      if (result.isError) {
        return {
          verdict: 'error',
          reason: readText(result) ?? 'The proof verifier session failed.',
          missingEvidence: [],
        };
      }
      const verdict = parseCompletionProofVerdict(result);
      return verdict
        ? verdict
        : {
            verdict: 'error',
            reason: 'The proof verifier returned an invalid verdict.',
            missingEvidence: [],
          };
    } catch (error) {
      return {
        verdict: 'error',
        reason: error instanceof Error ? error.message : String(error),
        missingEvidence: [],
      };
    }
  }
}
