import { sanitizeDiffDisplayText } from '../live-stream/SplitDiffPreview';
import { redactSessionPathForDisplay } from '../tools/filePathPrivacy';

function formatPath(path: string | undefined): string {
  const redactedPath = sanitizeDiffDisplayText(redactSessionPathForDisplay(path) ?? '').trim();
  if (!redactedPath) return '';
  const parts = redactedPath.split('/');
  if (parts.length > 4) {
    return '.../' + parts.slice(-3).join('/');
  }
  return redactedPath;
}

export const FilePathLabel = ({ filePath }: { filePath?: string }) => {
  const label = formatPath(filePath);
  if (!label) return null;
  const suffixMatch = label.match(/^(.*?)(\.[^./\\]+)$/u);
  const pathStem = suffixMatch?.[1] ?? label;
  const suffix = suffixMatch?.[2] ?? '';
  return (
    <span
      className="flex min-w-0 items-center rounded-md border border-[var(--aglit-line-soft)] bg-muted/40 px-1.5 py-0.5 font-mono text-[10px] text-foreground/75"
      title={sanitizeDiffDisplayText(redactSessionPathForDisplay(filePath) ?? '')}
    >
      <span className="min-w-0 truncate text-left" style={{ direction: 'rtl' }}>
        <bdi dir="ltr">{pathStem}</bdi>
      </span>
      {suffix ? <span className="shrink-0 font-semibold text-foreground">{suffix}</span> : null}
    </span>
  );
};

