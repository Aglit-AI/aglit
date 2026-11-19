type ProofCase = { id: string; status: 'passed' | 'failed' | 'blocked' | 'not-verified'; evidence: string[] };
export type PipelineProof =
  | { kind: 'aglit-canary-acceptance-v1' | 'aglit-canary-acceptance-v2'; sourceCommit: string; target: string; expectedVersion: string; installedVersion: string; cases: ProofCase[] }
  | { kind: 'aglit-workflow-result-v1'; sourceCommit: string; status: 'succeeded' | 'failed' | 'blocked'; response: string; cases: ProofCase[] };

/** Self-contained for the serialized shell; mirrors PipelineStepAttempt.task metadata. */
export function proofDeviceId(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[a-f0-9]{16}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(value);
}

/** Only a complete structured return message supplies proof; log prose is not a report. */
export function readPipelineProof(message: string, truncated: boolean): PipelineProof | null {
  if (truncated || message.length > 49152) return null;
  try {
    const value = JSON.parse(message);
    if (value?.kind === 'aglit-workflow-result-v1') {
      if (!['succeeded', 'failed', 'blocked'].includes(value.status) ||
          typeof value.response !== 'string' || value.response.length > 32768 ||
          !/^[a-f0-9]{40}$/.test(value.sourceCommit) || !/^[a-f0-9]{64}$/.test(value.configRevision) ||
          !['attemptId', 'pipelineId', 'runId'].every(key =>
            typeof value[key] === 'string' && /^[A-Za-z0-9._:-]{1,200}$/.test(value[key])) ||
          !Array.isArray(value.proof) || value.proof.length > 32 ||
          !value.proof.every((ref: unknown) => typeof ref === 'string' && ref.length > 0 && ref.length <= 16384)) return null;
      return { kind: value.kind, sourceCommit: value.sourceCommit, status: value.status, response: value.response,
        cases: [{ id: 'workflow', status: value.status === 'succeeded' ? 'passed' : value.status, evidence: value.proof }] };
    }
    if (!value || !['aglit-canary-acceptance-v1', 'aglit-canary-acceptance-v2'].includes(value.kind)) return null;
    if (value.kind === 'aglit-canary-acceptance-v2') {
      const candidate = value.candidate;
      if (!candidate || candidate.kind !== 'aglit-release-candidate-v1' || candidate.sourceCommit !== value.sourceCommit ||
          value.expectedVersion !== candidate.version ||
          !/^[a-f0-9]{64}$/.test(candidate.artifactSha256) ||
          ![candidate.version, candidate.build, value.installedVersion, value.installedBuild].every(text => typeof text === 'string' && text.length > 0 && text.length <= 128)) return null;
      value.expectedVersion = candidate.version + ' (' + candidate.build + ')';
      value.installedVersion += ' (' + value.installedBuild + ')';
    }
    if (
        !/^[a-f0-9]{40}$/.test(value.sourceCommit) || !['miki', 'joe', 'ios', 'android'].includes(value.target) ||
        ![value.expectedVersion, value.installedVersion].every(text => typeof text === 'string' && text.length > 0 && text.length <= 300) ||
        !Array.isArray(value.cases) || !value.cases.length || value.cases.length > 64) return null;
    if (value.kind === 'aglit-canary-acceptance-v2' && value.cases.length !== 1) return null;
    const ids = new Set<string>();
    for (const item of value.cases) {
      if (!item || typeof item.id !== 'string' || !/^[a-z0-9-]{1,80}$/.test(item.id) || ids.has(item.id) ||
          !['passed', 'failed', 'blocked', 'not-verified'].includes(item.status) ||
          !Array.isArray(item.evidence) || item.evidence.length > 32 ||
          !item.evidence.every((ref: unknown) => typeof ref === 'string' && ref.length > 0 && ref.length <= 16384) ||
          item.status === 'passed' && !item.evidence.length) return null;
      ids.add(item.id);
    }
    return value;
  } catch { return null; }
}

/** Restrict preview reads to ordinary image assets in this exact workflow task. */
export function proofImageReference(reference: string, sessionId?: string, employeeId?: string): boolean {
  try {
    if (typeof reference !== 'string' || reference.length > 16384 || !reference.startsWith('/session-assets/') || /[?#]/.test(reference)) return false;
    const [owner, session, ...parts] = reference.slice('/session-assets/'.length).split('/').map(decodeURIComponent);
    return Boolean(sessionId && session === sessionId && employeeId && /^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/.test(employeeId) &&
      (owner === employeeId || owner === 'sessions') &&
      parts.length && parts.every(part => part && part !== '.' && part !== '..' && part !== 'host-file' && !/[\\/\u0000]/.test(part)) &&
      /\.(png|jpe?g|webp|gif|avif)$/i.test(parts.at(-1)!));
  } catch { return false; }
}
