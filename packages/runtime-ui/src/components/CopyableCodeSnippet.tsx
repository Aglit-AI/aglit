import { memo, useCallback, useEffect, useRef, useState } from 'react';

type CopyableCodeSnippetProps = {
  code: string;
  language?: string;
  className?: string;
};

export const CopyableCodeSnippet = memo(function CopyableCodeSnippet({
  code,
  language = 'bash',
  className,
}: CopyableCodeSnippetProps) {
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<number | null>(null);

  const handleCopy = useCallback(async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      } else if (typeof document !== 'undefined') {
        const textarea = document.createElement('textarea');
        textarea.value = code;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopied(true);
      if (timeoutRef.current) {
        window.clearTimeout(timeoutRef.current);
      }
      timeoutRef.current = window.setTimeout(() => setCopied(false), 2000);
    } catch (error) {
      console.error('Failed to copy snippet', error);
    }
  }, [code]);

  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        window.clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  return (
    <div
      className={`relative rounded-xl border border-slate-800/80 bg-slate-950/70 p-4 ${className ?? ''}`.trim()}
    >
      <button
        type="button"
        onClick={handleCopy}
        className="absolute right-3 top-3 inline-flex items-center gap-1 rounded-lg border border-slate-700/60 bg-slate-900/70 px-2 py-1 text-[11px] font-semibold text-slate-200 transition hover:border-sky-400/50 hover:text-sky-100"
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
      <pre className="whitespace-pre-wrap text-[11px] leading-5 text-blue-100/80">
        <code className={`language-${language}`}>{code}</code>
      </pre>
    </div>
  );
});
