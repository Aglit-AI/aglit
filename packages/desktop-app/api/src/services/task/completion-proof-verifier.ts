import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

import type { AgentConfig, CallToolResult } from '@aglit-ai/types';

import type { AgentManagementService } from '../agent/agent-management-service';
import type { ToolsProviderService } from '../tool/tools-provider-service';
import { PathManager } from '../../utils/path-manager';

export const COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT = [
  'You are the Completion Proof Verifier. You are a strict, read-only evidence reviewer.',
  'Judge only whether the completion claim and attached proof directly demonstrate the completed item.',
  'Reject missing, blank, stale, irrelevant, cropped, obscured, ambiguous, or merely preparatory proof.',
  'Reject prose claims alone. Reject logs, source code, tests, or process existence when the claimed outcome requires a rendered UI, device, interaction, or persisted product state.',
  'Reject proof that shows only a nearby state, a partial result, or an assertion without the requested end state.',
  'Require the richest practical proof for the claim: use video or a screen recording for interactive features, multi-step workflows, animation, streaming, input, reconnects, and other behavior over time; use a fresh inspected image for a simple static state or smaller visual change.',
  'A single still image is insufficient for a behavioral or workflow claim when the result depends on a sequence of actions. Fail with the exact recording or corroborating runtime evidence that is missing.',
  'For created media and files, require a rendered preview of the finished artifact and the underlying deliverable when applicable; do not accept source material or an intermediate state as final proof.',
  'Do not inspect unrelated history, perform work, repair work, call tools, or start another task.',
  'Return only one JSON object. If failing, ask only for the smallest specific evidence needed to substantiate the claim.',
  'The JSON schema is: {"verdict":"pass"|"fail","reason":"specific concise explanation","missingEvidence":["specific missing fact"]}.',
].join('\n');

export type CompletionProofKind = 'todo' | 'task';

export type CompletionProofVerificationRequest = {
  kind: CompletionProofKind;
  sourceAgentId: string;
  sourceSessionId?: string;
  itemId: string;
  title: string;
  completionClaim: string;
  proofImageAssetUri?: string;
};

export type CompletionProofVerdict = {
  verdict: 'pass' | 'fail' | 'error';
  reason: string;
  missingEvidence: string[];
  verifierSessionId?: string;
};

export const isCompletionProofVerifierEnabled = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.AGLIT_ENABLE_COMPLETION_PROOF_VERIFIER?.trim().toLowerCase() !== 'false';

const COMPLETION_PROOF_VERDICT_CACHE_TTL_MS = 10 * 60 * 1000;
const COMPLETION_PROOF_VERDICT_CACHE_MAX_ENTRIES = 256;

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
    private readonly getToolsProvider: () => ToolsProviderService | undefined
  ) {}

  verify(request: CompletionProofVerificationRequest): Promise<CompletionProofVerdict> {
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
    const key = [
      request.kind,
      request.itemId,
      request.completionClaim,
      request.proofImageAssetUri ?? 'no-proof',
    ].join(':');
    const cached = this.recentVerdicts.get(key);
    if (cached && cached.expiresAt > Date.now()) {
      return Promise.resolve(cached.verdict);
    }
    if (cached) this.recentVerdicts.delete(key);
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const pending = this.enqueue(() => this.runVerification(request))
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
    request: CompletionProofVerificationRequest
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

    const sourceAgent = await this.agentService.getAgent(request.sourceAgentId).catch(() => null);
    // One hidden reviewer conversation per completed item. A failed item can be reopened and its
    // next proof attempt is reviewed in this same session, while unrelated items never share
    // reviewer context.
    const reviewerItemKey = createHash('sha256')
      .update(`${request.sourceAgentId}:${request.kind}:${request.itemId}`)
      .digest('hex')
      .slice(0, 24);
    const verifierSessionId = `proof-verifier-${request.kind}-${reviewerItemKey}`;
    const verifierAgent = this.agentService.registerEphemeralAgent(
      {
        id: 'completion-proof-verifier',
        name: 'Task Proof Validator',
        hidden: true,
        toolIds: [],
        systemPrompt: COMPLETION_PROOF_VERIFIER_SYSTEM_PROMPT,
        ...(sourceAgent?.providerSettings
          ? { providerSettings: sourceAgent.providerSettings }
          : {}),
      } as AgentConfig,
      { ttlMs: 10 * 60 * 1000 }
    );

    const prompt = [
      `Completion kind: ${request.kind}`,
      `Completed item: ${request.title}`,
      `Completion claim: ${request.completionClaim}`,
      `Proof attached: ${proofImagePath ? 'yes' : 'no'}`,
      '',
      'Assess only the completed item, completion claim, and attached proof above.',
    ].join('\n');

    try {
      const result = (await toolsProvider.executeTool(
        'p1_chat',
        {
          action: 'send_message',
          message: prompt,
          agent_id: verifierAgent.id,
          session_id: verifierSessionId,
          hidden: true,
          focus: false,
          completion_mode: 'response',
          enable_agent_mode: false,
          reasoning_effort: 'low',
          ...(proofImagePath
            ? {
                image_attachment: {
                  path: proofImagePath,
                  mime_type: inferProofMimeType(proofImagePath),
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
