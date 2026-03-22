import { useTypedTranslation } from '../../i18n';
import { useApprovalsDialogStateStore } from '../../stores/approvals-dialog-state-store';
import { mobileAppStyles as styles } from '../../styles/mobileAppStyles';
import { ApprovalDialog } from '../home/MobileAuxiliaryDialogs';

export function MobileApprovalsDialog() {
  const { t } = useTypedTranslation();
  const visible = useApprovalsDialogStateStore(state => state.showApprovalDialog);
  const pendingApprovals = useApprovalsDialogStateStore(state => state.pendingApprovals);
  const page = useApprovalsDialogStateStore(state => state.approvalPage);
  const setVisible = useApprovalsDialogStateStore(state => state.setShowApprovalDialog);
  const openApproval = useApprovalsDialogStateStore(state => state.openApproval);
  const setPage = useApprovalsDialogStateStore(state => state.setApprovalPage);

  return (
    <ApprovalDialog
      visible={visible}
      styles={styles}
      title={t('mobile.pendingApprovals')}
      emptyLabel={t('mobile.noPendingApprovals')}
      hint="Tap a conversation to review and approve the pending tool."
      approvals={pendingApprovals}
      page={page}
      onClose={() => setVisible(false)}
      onSelectApproval={approval => {
        openApproval(approval);
      }}
      onPrevPage={() => setPage(current => Math.max(0, current - 1))}
      onNextPage={() => setPage(current => current + 1)}
    />
  );
}
