import { create } from 'zustand';

export const useApprovalsDialogStateStore = create(set => ({
  showApprovalDialog: false,
  approvalPage: 0,
  pendingApprovals: [],
  openApproval: () => {},
  setShowApprovalDialog: value => set({ showApprovalDialog: value }),
  setApprovalPage: value =>
    set(state => ({
      approvalPage: typeof value === 'function' ? value(state.approvalPage) : value,
    })),
  setPendingApprovals: value => set({ pendingApprovals: value }),
  setOpenApproval: value => set({ openApproval: value }),
}));
