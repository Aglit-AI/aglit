import { CheckCircle2, ChevronRight, CircleAlert, RotateCcw } from 'lucide-react';

export interface AideReviewReport {
  outcome: 'accepted' | 'rework' | 'blocked';
  goalSha256: string;
  feedback: string;
  criterionPassed: boolean;
  disqualified: boolean;
  proofs: Array<{
    producerExecutionId: string;
    reviewerExecutionId: string;
    artifactPath: string;
    artifactSha256: string;
  }>;
}

/** Presentation only: a reviewer report does not establish controller acceptance. */
export function parseAideReviewReport(content: unknown): AideReviewReport | null {
  if (typeof content !== 'string' || content.length > 32768) return null;
  try {
    const value = JSON.parse(content);
    const fields = ['outcome', 'goalSha256', 'feedback', 'criterionPassed', 'disqualified', 'proofs'];
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).length !== fields.length || fields.some(key => !(key in value)) ||
        !['accepted', 'rework', 'blocked'].includes(value.outcome) ||
        typeof value.goalSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.goalSha256) ||
        typeof value.feedback !== 'string' || !value.feedback.trim() || value.feedback.length > 8000 ||
        typeof value.criterionPassed !== 'boolean' || typeof value.disqualified !== 'boolean' ||
        !Array.isArray(value.proofs) || value.proofs.length > 20) return null;
    const proofFields = ['producerExecutionId', 'reviewerExecutionId', 'artifactPath', 'artifactSha256'];
    if (value.proofs.some((proof: unknown) => {
      if (!proof || typeof proof !== 'object' || Array.isArray(proof)) return true;
      const record = proof as Record<string, unknown>;
      return Object.keys(record).length !== proofFields.length ||
        proofFields.some(key => typeof record[key] !== 'string' || !record[key] || (record[key] as string).length > 4096) ||
        !/^[a-f0-9]{64}$/.test(String(record.artifactSha256));
    })) return null;
    return value as AideReviewReport;
  } catch {
    return null;
  }
}

export function AideOutcomeCard({ report, employeeName }: { report: AideReviewReport; employeeName?: string | null }) {
  const label = { accepted: 'Accepted', rework: 'Rework requested', blocked: 'Blocked' }[report.outcome];
  const Icon = report.outcome === 'accepted' ? CheckCircle2 : report.outcome === 'rework' ? RotateCcw : CircleAlert;
  return (
    <details className="group min-w-0 max-w-full rounded border border-border/70 bg-muted/25 text-foreground" data-aide-outcome={report.outcome}>
      <summary className="flex cursor-pointer list-none items-start gap-1.5 px-2 py-1.5 text-[10px] leading-relaxed transition-colors hover:bg-muted/50 [&::-webkit-details-marker]:hidden">
        <Icon size={12} className="mt-0.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 break-words"><span className="font-medium">AIDE review · {label}</span>{employeeName ? <span className="text-muted-foreground"> · {employeeName}</span> : null}</span>
        <ChevronRight size={12} className="ml-auto mt-0.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
      </summary>
      <div className="space-y-2 border-t border-border/50 px-3 py-2 text-xs leading-relaxed">
        <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{report.feedback}</p>
        <p className="text-[10px] text-muted-foreground">Reviewer report · Criterion {report.criterionPassed ? 'met' : 'not met'}{report.disqualified ? ' · Disqualified' : ''} · {report.proofs.length} evidence {report.proofs.length === 1 ? 'item' : 'items'}</p>
        <details className="text-[10px] text-muted-foreground">
          <summary className="cursor-pointer">Report data</summary>
          <pre className="mt-2 whitespace-pre-wrap break-all">{JSON.stringify(report, null, 2)}</pre>
        </details>
      </div>
    </details>
  );
}
