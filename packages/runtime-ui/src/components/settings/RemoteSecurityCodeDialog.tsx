import type { ReactNode } from 'react';
import { Dialog } from '../Dialog';
import { TwoFactorHeader } from '../shared/TwoFactorHeader';
import { useTypedTranslation } from '../../i18n';

/** Shared 2FA surface for physical approval and security-code entry. */
export function RemoteSecurityCodeDialog({ isOpen, onClose, children, standalone = false, entry = false, zIndex, description }: {
  isOpen: boolean; onClose(): void; children: ReactNode; standalone?: boolean; entry?: boolean; zIndex?: number; description?: string;
}) {
  const { t } = useTypedTranslation();
  const content = <div className={standalone ? "flex min-h-0 flex-1 flex-col gap-6" : "space-y-6"}><TwoFactorHeader title={t(entry ? 'security.twoFactor.verifyDevice' : 'dialogs.remoteDevice.title')} description={description} />{children}</div>;
  if (!isOpen) return null;
  // The native window is already the dialog; do not nest a modal/backdrop in it.
  if (standalone) return <div role="dialog" aria-modal="true" aria-label="Remote sign-in approval"
    className="flex h-screen min-h-0 w-full flex-col overflow-auto bg-[var(--aglit-color-surface)] p-8 text-[var(--aglit-color-text)]">{content}</div>;
  return <Dialog isOpen={isOpen} onClose={onClose} maxWidth="md" headerContent={null}
    showCloseButton={false} compactNavigation={false} fullScreenOnCompact={false}
    zIndex={zIndex} contentClassName="p-0">
    <div className="p-8">{content}</div>
  </Dialog>;
}
