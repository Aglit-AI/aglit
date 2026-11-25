import { LocalSdkHttpResponseError } from '@aglit-ai/sdk';
import { isHighRiskScore } from '@aglit-ai/runtime-api/provider/approval-policy';

/** Ordinary calls return a result or a deferred receipt; approvals and explicit waits stay open. */
export function resolveMcpTransportDeadline(
  toolId: string,
  args: Record<string, unknown>,
  requiresApproval: boolean,
  deadlineMs = 60_000
): number | undefined {
  if (
    requiresApproval ||
    isHighRiskScore(args.x_aglit_ai_risk_score) ||
    [args.x_aglit_ai_approval_request, args.x_aglit_approval_request].some(
      value => typeof value === 'string' && value.trim().length > 0
    )
  )
    return undefined;
  if (
    toolId === 'p1_system' &&
    ['wait', 'respond_to_user', 'request_clarification', 'request_user_input'].includes(
      String(args.action)
    )
  ) {
    return undefined;
  }
  return Number.isFinite(deadlineMs) && deadlineMs >= 1_000 ? deadlineMs : 60_000;
}

// The stdio boundary serializes only Error.message. Keep recognized transport causes there,
// without copying nested messages, request headers, URLs, or arbitrary error properties.
const describeUnknownTransportFailure = (error: unknown, depth = 0): string | undefined => {
  if (depth > 4) return undefined;
  if (error instanceof LocalSdkHttpResponseError)
    return error.httpStatus >= 502 && error.httpStatus <= 504
      ? `HTTP ${error.httpStatus}`
      : undefined;
  if (!(error instanceof Error)) return undefined;
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return error.name;
  const code = (error as NodeJS.ErrnoException).code;
  if (
    [
      'ECONNRESET',
      'ETIMEDOUT',
      'UND_ERR_SOCKET',
      'UND_ERR_HEADERS_TIMEOUT',
      'UND_ERR_BODY_TIMEOUT',
    ].includes(code ?? '')
  )
    return code;
  const cause: unknown = 'cause' in error ? error.cause : undefined;
  return cause !== undefined && cause !== error
    ? describeUnknownTransportFailure(cause, depth + 1)
    : undefined;
};

const unknownOutcomeMessage = (executionId: string): string =>
  'Outcome unknown. ' +
  `Inspect p1_system action=view_tool_result toolExecutionId=${executionId} before retrying any mutation. ` +
  'If no execution record exists, diagnose runtime admission; do not keep waiting on this closed request.';

/** One request only. A missing response is an unknown outcome, never permission to replay it. */
export async function executeWithMcpTransportDeadline<T>(
  invoke: (signal: AbortSignal) => Promise<T>,
  deadlineMs: number | undefined,
  executionId: string
): Promise<T> {
  const controller = new AbortController();
  const timer =
    deadlineMs === undefined
      ? undefined
      : setTimeout(
          () =>
            controller.abort(
              new Error(
                `Local tool transport did not return a result within ${deadlineMs}ms. ` +
                  unknownOutcomeMessage(executionId)
              )
            ),
          deadlineMs
        );
  try {
    return await invoke(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    const transportFailure = describeUnknownTransportFailure(error);
    if (transportFailure) {
      throw Object.assign(
        new Error(
          `Local tool transport failed (${transportFailure}): ${error instanceof Error ? error.message : String(error)}. ` +
            unknownOutcomeMessage(executionId)
        ),
        { cause: error }
      );
    }
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
