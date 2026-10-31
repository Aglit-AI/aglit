export interface OlderTimelineHistoryRequestState {
  allowRequest: boolean;
  scrollTop: number;
  triggerOffset: number;
  hasOlderHistory: boolean;
  canRequestOlderHistory: boolean;
  isLoadingOlderHistory: boolean;
  isRequestPending: boolean;
  isAtBottom?: boolean;
  isScrollingTowardStart: boolean;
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
  isScrollingTowardStart,
}: OlderTimelineHistoryRequestState): boolean =>
  allowRequest &&
  !isAtBottom &&
  isScrollingTowardStart &&
  scrollTop <= triggerOffset &&
  hasOlderHistory &&
  canRequestOlderHistory &&
  !isLoadingOlderHistory &&
  !isRequestPending;
