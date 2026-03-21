import { ApprovalDialog } from '../home/MobileAuxiliaryDialogs';
import { useApprovalsDialogStoreState } from '../../stores/approvals-dialog-store';

export function MobileApprovalsDialog() {
  const dialogState = useApprovalsDialogStoreState(state => state.dialogState);
  if (!dialogState) {
    return null;
  }

  return (
    <ApprovalDialog
      visible={dialogState.visible}
      styles={dialogState.styles}
      title={dialogState.t('mobile.pendingApprovals')}
      emptyLabel={dialogState.t('mobile.noPendingApprovals')}
      hint="Tap a conversation to review and approve the pending tool."
      approvals={dialogState.pendingApprovals}
      page={dialogState.page}
      onClose={() => dialogState.setVisible(false)}
      onSelectApproval={approval => {
        dialogState.openApproval(approval);
      }}
      onPrevPage={() => dialogState.setPage(current => Math.max(0, current - 1))}
      onNextPage={() => dialogState.setPage(current => current + 1)}
    />
  );
}
