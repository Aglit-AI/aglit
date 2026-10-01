import { getTaskDisplayCategories } from './taskDisplayCategories';

describe('task display categories', () => {
  it('hides catalog team and cadence labels without changing stored user tags', () => {
    const categories = ['aglit-squad', 'manager-cadence', 'daily-standup', 'Managed', 'delivery-review'];
    expect(getTaskDisplayCategories(categories)).toEqual(['delivery-review']);
    expect(categories).toEqual(['aglit-squad', 'manager-cadence', 'daily-standup', 'Managed', 'delivery-review']);
  });

  it('preserves unrelated tags and cadence-like user labels outside catalog tasks', () => {
    expect(getTaskDisplayCategories(['demo-team', 'tax', 'daily-standup', 'weekly', 'my-team', 'Managed']))
      .toEqual(['tax', 'daily-standup', 'weekly', 'my-team', 'Managed']);
  });
});