import { create } from 'zustand';

type ApprovalPageUpdater = number | ((current: number) => number);

export type ApprovalDialogItem = {
  sessionId: string;
  agentId: string;
  agentName: string;
  title: string;
};

type ApprovalsDialogState = {
  showApprovalDialog: boolean;
  approvalPage: number;
  pendingApprovals: ApprovalDialogItem[];
  openApproval: (approval: ApprovalDialogItem) => void;
  setShowApprovalDialog: (value: boolean) => void;
  setApprovalPage: (value: ApprovalPageUpdater) => void;
  setPendingApprovals: (value: ApprovalDialogItem[]) => void;
  setOpenApproval: (value: (approval: ApprovalDialogItem) => void) => void;
};

export const useApprovalsDialogStateStore = create<ApprovalsDialogState>(set => ({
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
