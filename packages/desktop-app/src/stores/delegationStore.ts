import { create } from 'zustand';

export interface DelegationRecord {
  id: string;
  parentSessionId: string;
  parentAgentId: string;
  parentAgentName?: string;
  targetAgentId?: string;
  targetAgentName?: string;
  childSessionId?: string;
  childAgentId?: string;
  childAgentName?: string;
  status: 'running' | 'completed';
  startedAt: string;
  completedAt?: string;
}

interface DelegationState {
  records: Record<string, DelegationRecord>;
  linksByParent: Record<string, string[]>;
  linksByChild: Record<string, string>;
  registerDelegation: (payload: {
    parentSessionId: string;
    parentAgentId: string;
    parentAgentName?: string;
    targetAgentId?: string;
    targetAgentName?: string;
  }) => string;
  attachChild: (payload: {
    parentSessionId: string;
    childSessionId?: string | null;
    childAgentId?: string | null;
    childAgentName?: string | null;
  }) => void;
  markCompleted: (payload: { parentSessionId: string; childSessionId?: string | null }) => void;
  clear: () => void;
}

const createRecordId = (parentSessionId: string) =>
  `${parentSessionId}::${Date.now()}::${Math.random().toString(36).slice(2, 8)}`;

export const useDelegationStore = create<DelegationState>((set, get) => ({
  records: {},
  linksByParent: {},
  linksByChild: {},

  registerDelegation: ({
    parentSessionId,
    parentAgentId,
    parentAgentName,
    targetAgentId,
    targetAgentName,
  }) => {
    if (!parentSessionId) {
      return '';
    }

    const id = createRecordId(parentSessionId);
    const startedAt = new Date().toISOString();
    const record: DelegationRecord = {
      id,
      parentSessionId,
      parentAgentId,
      parentAgentName,
      targetAgentId,
      targetAgentName,
      status: 'running',
      startedAt,
    };

    set(state => {
      const existing = state.linksByParent[parentSessionId] || [];
      return {
        records: {
          ...state.records,
          [id]: record,
        },
        linksByParent: {
          ...state.linksByParent,
          [parentSessionId]: [...existing, id],
        },
        linksByChild: { ...state.linksByChild },
      };
    });

    return id;
  },

  attachChild: ({ parentSessionId, childSessionId, childAgentId, childAgentName }) => {
    if (!parentSessionId) {
      return;
    }

    set(state => {
      const recordIds = state.linksByParent[parentSessionId];
      if (!recordIds || recordIds.length === 0) {
        return state;
      }

      const latestId = [...recordIds].reverse().find(recordId => {
        const rec = state.records[recordId];
        return rec && rec.status === 'running' && !rec.childSessionId;
      });

      if (!latestId) {
        return state;
      }

      const record = state.records[latestId];
      if (!record) {
        return state;
      }

      const updatedRecord: DelegationRecord = {
        ...record,
        childSessionId: childSessionId ?? record.childSessionId,
        childAgentId: (childAgentId ?? undefined) || record.childAgentId,
        childAgentName: (childAgentName ?? undefined) || record.childAgentName,
      };

      const nextRecords = {
        ...state.records,
        [latestId]: updatedRecord,
      };

      const nextLinksByChild = { ...state.linksByChild };
      if (childSessionId) {
        nextLinksByChild[childSessionId] = latestId;
      }

      return {
        records: nextRecords,
        linksByParent: state.linksByParent,
        linksByChild: nextLinksByChild,
      };
    });
  },

  markCompleted: ({ parentSessionId, childSessionId }) => {
    if (!parentSessionId) {
      return;
    }

    set(state => {
      const recordIds = state.linksByParent[parentSessionId];
      if (!recordIds || recordIds.length === 0) {
        return state;
      }

      const targetId = [...recordIds].reverse().find(recordId => {
        const rec = state.records[recordId];
        if (!rec) return false;
        if (rec.status === 'completed') return false;
        if (childSessionId) {
          return rec.childSessionId === childSessionId || !rec.childSessionId;
        }
        return true;
      });

      if (!targetId) {
        return state;
      }

      const record = state.records[targetId];
      if (!record) {
        return state;
      }

      const updatedRecord: DelegationRecord = {
        ...record,
        status: 'completed',
        completedAt: new Date().toISOString(),
        childSessionId: childSessionId ?? record.childSessionId,
      };

      return {
        records: {
          ...state.records,
          [targetId]: updatedRecord,
        },
        linksByParent: state.linksByParent,
        linksByChild: state.linksByChild,
      };
    });
  },

  clear: () => set({ records: {}, linksByParent: {}, linksByChild: {} }),
}));

export type { DelegationState };
