import { planningCycleDate, shiftPlanningCycle } from './taskTimelineDate';

describe('planning cycles', () => {
  it('uses Monday for Sunday and Monday dates', () => {
    expect(planningCycleDate(new Date(2026, 8, 27, 12))).toBe('2026-09-21');
    expect(planningCycleDate(new Date(2026, 8, 28, 12))).toBe('2026-09-28');
  });

  it('navigates historical weeks across month boundaries', () => {
    expect(shiftPlanningCycle('2026-09-28', -1)).toBe('2026-09-21');
    expect(shiftPlanningCycle('2026-09-28', 1)).toBe('2026-10-05');
  });
});
