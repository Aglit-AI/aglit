import { create } from 'zustand';

type ApprovalPageUpdater = number | ((current: number) => number);

type ApprovalsDialogState = {
  showApprovalDialog: boolean;
  approvalPage: number;
  setShowApprovalDialog: (value: boolean) => void;
  setApprovalPage: (value: ApprovalPageUpdater) => void;
};

export const useApprovalsDialogStateStore = create<ApprovalsDialogState>(set => ({
  showApprovalDialog: false,
  approvalPage: 0,
  setShowApprovalDialog: value => set({ showApprovalDialog: value }),
  setApprovalPage: value =>
    set(state => ({
      approvalPage: typeof value === 'function' ? value(state.approvalPage) : value,
    })),
}));
