export interface OlderTimelineHistoryRequestState {
  allowRequest: boolean;
  scrollTop: number;
  triggerOffset: number;
  hasOlderHistory: boolean;
  canRequestOlderHistory: boolean;
  isLoadingOlderHistory: boolean;
  isRequestPending: boolean;
  isAtBottom?: boolean;
}

export const shouldRequestOlderTimelineHistory = ({
  allowRequest,
  scrollTop,
  triggerOffset,
  hasOlderHistory,
  canRequestOlderHistory,
  isLoadingOlderHistory,
  isRequestPending,
  isAtBottom = false,
}: OlderTimelineHistoryRequestState): boolean =>
  allowRequest &&
  !isAtBottom &&
  scrollTop <= triggerOffset &&
  hasOlderHistory &&
  canRequestOlderHistory &&
  !isLoadingOlderHistory &&
  !isRequestPending;
