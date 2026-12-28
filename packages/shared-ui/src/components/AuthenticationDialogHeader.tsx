import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { AUTHENTICATION_DIALOG_CSS, AUTHENTICATION_SECURITY_ICON_SVG } from '@aglit-ai/types';

/** One account-authentication heading across web, mobile WebViews and Desktop. */
export function AuthenticationDialogHeader({ title, description, onClose, companyLogoSrc, companyName, className = '' }: {
  title: ReactNode; description?: ReactNode; onClose?: () => void;
  companyLogoSrc?: string | null; companyName?: string; className?: string;
}) {
  return <header className={`relative px-8 pt-8 pb-6 text-center ${className}`}>
    <style>{AUTHENTICATION_DIALOG_CSS}</style>
    {onClose && <button type="button" onClick={onClose} aria-label="Close" className="absolute right-4 top-4 flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-100 hover:text-neutral-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"><X size={16} /></button>}
    <div className="aglit-auth-dialog" style={{ width: '100%', padding: 0 }}>
      <div className="auth-icon" dangerouslySetInnerHTML={{ __html: AUTHENTICATION_SECURITY_ICON_SVG }} />
      {companyLogoSrc && companyName && companyName !== 'Aglit AI' && companyName !== 'Aglit Labs' && <img src={companyLogoSrc} alt={companyName} className="mx-auto mb-3 h-8 w-8 object-contain" />}
      <h2>{title}</h2>
      {description && <p>{description}</p>}
    </div>
  </header>;
}
