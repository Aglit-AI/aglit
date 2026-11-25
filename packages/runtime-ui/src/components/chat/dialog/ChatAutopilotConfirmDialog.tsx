import ReactDOM from 'react-dom';

import { useTypedTranslation } from '../../../i18n';
import { AnchoredDialog } from '../../AnchoredDialog';

type ChatAutopilotConfirmDialogProps = {
  isOpen: boolean;
  onResolve: (enabled: boolean) => void;
};

export const ChatAutopilotConfirmDialog = ({
  isOpen,
  onResolve,
}: ChatAutopilotConfirmDialogProps) => {
  const { t } = useTypedTranslation();
  if (!isOpen) {
    return null;
  }
  const bullets = [
    t('chat.autopilotDialog.bullet1'),
    t('chat.autopilotDialog.bullet2'),
    t('chat.autopilotDialog.bullet3'),
  ].map(bullet => bullet.replace(/^\s*•\s*/u, ''));

  return ReactDOM.createPortal(
    <AnchoredDialog modal zIndex={100016}
            isOpen={true}
            onClose={() => onResolve(false)}
            title={t('chat.autopilotDialog.title')}
            description={t('chat.autopilotDialog.description')}
            widthClassName="w-[min(92vw,20rem)]"
            compact={true}
            primaryAction={{
              label: t('chat.autopilotDialog.confirmEnable'),
              onClick: () => onResolve(true),
            }}
            secondaryAction={{
              label: t('common.action.cancel'),
              onClick: () => onResolve(false),
            }}
          >
            <div className="space-y-3 text-[11px] text-slate-200">
              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-100">
                {t('chat.autopilotDialog.warning')}
              </div>
              <ul className="list-disc space-y-1 pl-4 text-[11px] text-slate-300">
                {bullets.map((bullet, index) => (
                  <li key={`${index}-${bullet}`}>{bullet}</li>
                ))}
              </ul>
            </div>
          </AnchoredDialog>,
    document.body
  );
};
