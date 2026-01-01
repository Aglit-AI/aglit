import type { ReactNode } from 'react';

import { useTypedTranslation } from '../i18n';

interface AnywhereAccessHintProps {
  onOpenDialog: () => void;
  className?: string;
  children?: ReactNode;
}

export function AnywhereAccessHint({ onOpenDialog, className, children }: AnywhereAccessHintProps) {
  const { t } = useTypedTranslation();
  return (
    <div className={className}>
      <p className="text-sm text-red-200">
        {children ?? t('webApp.anywhereAccess.notSetUp')}{' '}
        <button
          type="button"
          onClick={onOpenDialog}
          className="font-semibold text-sky-200 underline underline-offset-2 transition hover:text-sky-100"
        >
          {t('webApp.anywhereAccess.enable')}
        </button>
      </p>
    </div>
  );
}
