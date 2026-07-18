export interface OlderTimelineHistoryRequestState {
  allowRequest: boolean;
  scrollTop: number;
  triggerOffset: number;
  hasOlderHistory: boolean;
  canRequestOlderHistory: boolean;
  isLoadingOlderHistory: boolean;
  isRequestPending: boolean;
}

export const shouldRequestOlderTimelineHistory = ({
  allowRequest,
  scrollTop,
  triggerOffset,
  hasOlderHistory,
  canRequestOlderHistory,
  isLoadingOlderHistory,
  isRequestPending,
}: OlderTimelineHistoryRequestState): boolean =>
  allowRequest &&
  scrollTop <= triggerOffset &&
  hasOlderHistory &&
  canRequestOlderHistory &&
  !isLoadingOlderHistory &&
  !isRequestPending;
