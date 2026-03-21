import { useEffect, type Dispatch, type SetStateAction } from 'react';

import type { TypedTFunction } from '../../i18n';
import { useApprovalsDialogStoreState } from '../../stores/approvals-dialog-store';
import { useApprovalsDialogStateStore } from '../../stores/approvals-dialog-state-store';
import type { mobileAppStyles } from '../../styles/mobileAppStyles';

export type ApprovalDialogItem = {
  sessionId: string;
  agentId: string;
  agentName: string;
  title: string;
};

export type ApprovalsDialogViewState = {
  styles: typeof mobileAppStyles;
  t: TypedTFunction;
  visible: boolean;
  pendingApprovals: ApprovalDialogItem[];
  page: number;
  setVisible: (value: boolean) => void;
  openApproval: (approval: ApprovalDialogItem) => void;
  setPage: Dispatch<SetStateAction<number>>;
};

export type UseApprovalsDialogStoreProps = {
  styles: typeof mobileAppStyles;
  t: TypedTFunction;
  pendingApprovals: ApprovalDialogItem[];
  openApproval: (approval: ApprovalDialogItem) => void;
};

export function useApprovalsDialogStore(props: UseApprovalsDialogStoreProps): void {
  const setDialogState = useApprovalsDialogStoreState(state => state.setDialogState);
  const visible = useApprovalsDialogStateStore(state => state.showApprovalDialog);
  const page = useApprovalsDialogStateStore(state => state.approvalPage);
  const setVisible = useApprovalsDialogStateStore(state => state.setShowApprovalDialog);
  const setPage = useApprovalsDialogStateStore(
    state => state.setApprovalPage
  ) as Dispatch<SetStateAction<number>>;

  useEffect(() => {
    const nextState: ApprovalsDialogViewState = {
      ...props,
      visible,
      page,
      setVisible,
      setPage,
    };
    setDialogState(nextState);
  }, [page, props, setDialogState, setPage, setVisible, visible]);
}
