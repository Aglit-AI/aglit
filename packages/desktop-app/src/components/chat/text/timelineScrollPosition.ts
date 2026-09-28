export const isTimelineAtBottom = (
  scrollHeight: number,
  scrollTop: number,
  clientHeight: number
): boolean => scrollHeight - scrollTop - clientHeight <= 2;
