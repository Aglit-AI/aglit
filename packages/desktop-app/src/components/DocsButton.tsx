import { memo, type ButtonHTMLAttributes } from 'react';

import { BookOpen } from 'lucide-react';

type DocsButtonVariant = 'compact' | 'header';

type DocsButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  label?: string;
  iconSize?: number;
  variant?: DocsButtonVariant;
};

const variantClassNames: Record<DocsButtonVariant, string> = {
  compact:
    'inline-flex items-center gap-1 rounded-md border border-slate-600/50 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:text-slate-100 hover:bg-slate-900 hover:border-slate-500/60',
  header:
    'inline-flex items-center gap-2 rounded-lg border border-slate-700/60 bg-slate-900/60 px-3 py-2 text-sm font-semibold text-slate-100 transition hover:border-sky-400/40 hover:text-sky-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/60',
};

export const DocsButton = memo(function DocsButton({
  className,
  label = 'Docs',
  iconSize,
  variant = 'compact',
  title = 'Documentation',
  type = 'button',
  ...props
}: DocsButtonProps) {
  const resolvedIconSize = iconSize ?? (variant === 'header' ? 16 : 14);
  const classes = [variantClassNames[variant], className].filter(Boolean).join(' ');

  return (
    <button type={type} className={classes} title={title} {...props}>
      <BookOpen size={resolvedIconSize} />
      {label}
    </button>
  );
});
