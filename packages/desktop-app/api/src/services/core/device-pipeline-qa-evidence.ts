import { parseSessionAssetReference, type ToolExecutionRecord } from '@aglit-ai/types';

const deviceTools = new Set(['codex_native_cua', 'codex_native_browser', 'p1_codex_computer', 'p1_codex_browser', 'p1_iphone', 'p1_android']);

/** Native producers own these fields. A title or free-form text containing a
 * screenshot URL is not a capture receipt. */
function hasCapture(tool: ToolExecutionRecord, reference: string): boolean {
  const name = tool.toolExecutionContext?.resolvedToolId ?? tool.toolName;
  if (['p1_iphone', 'p1_android'].includes(name)) {
    const payloads = [tool.result?.structuredContent, tool.result?._meta?.result];
    for (const item of (tool.result?.content ?? []).slice(0, 24)) {
      if (item.type !== 'text' || typeof item.text !== 'string' || item.text.length > 65536) continue;
      try { payloads.push(JSON.parse(item.text)); } catch { /* Prose is not a native capture. */ }
    }
    return payloads.some(payload => payload?.success === true && payload.ok !== false && payload.sessionAssetUri === reference);
  }
  return tool.result?.structuredContent?.success === true &&
    tool.result.structuredContent.imageAssetUri === reference &&
    tool.result?._meta?.imageAssetUri === reference;
}

/** A model report cannot manufacture a screenshot or a native execution receipt.
 * Candidate/source admission remains owned by the Pipeline acceptance validator. */
export function verifyPipelineQaEvidence(input: {
  message: string; sessionId: string; employeeId: string; startedAt: string; finishedAt: string;
  tools: ToolExecutionRecord[];
}): string | null {
  let report: any;
  try { report = JSON.parse(input.message); } catch { return 'Native QA report is unavailable.'; }
  if (!['aglit-canary-acceptance-v1', 'aglit-canary-acceptance-v2'].includes(report?.kind) || !Array.isArray(report.cases))
    return 'Native QA report is unavailable.';
  const start = Date.parse(input.startedAt), end = Date.parse(input.finishedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 'Native QA run timestamps are unavailable.';
  const successful = input.tools.filter(tool => {
    const at = new Date(tool.timestamp).getTime();
    return at >= start && at <= end && tool.isError === false &&
      !['pending', 'rejected'].includes(tool.approvalStatus ?? '') &&
      (!tool.toolExecutionContext || tool.toolExecutionContext.status === 'completed') &&
      deviceTools.has(tool.toolExecutionContext?.resolvedToolId ?? tool.toolName) &&
      tool.result?.isError !== true;
  });
  for (const item of report.cases) {
    if (item?.status !== 'passed') continue;
    const images = Array.isArray(item.evidence) ? item.evidence.filter((reference: unknown) => {
      try {
        const asset = parseSessionAssetReference(reference);
        return asset.sessionId === input.sessionId && (!asset.employeeId || asset.employeeId === input.employeeId) &&
          !Object.keys(asset.query).length && !asset.assetPath.includes('host-file') &&
          /\.(png|jpe?g|webp|gif|avif)$/i.test(asset.assetPath.at(-1) ?? '');
      } catch { return false; }
    }) : [];
    if (!images.some((reference: string) => successful.some(tool => hasCapture(tool, reference))))
      return 'Native QA requires an original screenshot from a successful device tool in this task session.';
  }
  return null;
}
