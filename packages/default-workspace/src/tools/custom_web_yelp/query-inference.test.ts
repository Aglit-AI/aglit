import { inferFindFoodQuery } from './query-inference';

describe('inferFindFoodQuery', () => {
  it('returns the explicit query when present', () => {
    expect(
      inferFindFoodQuery({
        query: 'dumplings',
        toolReason: 'Search Yelp for ramen near San Francisco',
      })
    ).toBe('dumplings');
  });

  it('infers a Yelp search query from the tool reason', () => {
    expect(
      inferFindFoodQuery({
        toolReason: 'Search Yelp for best dumplings near San Francisco',
      })
    ).toBe('dumplings');
  });

  it('falls back to the parent tool reason when needed', () => {
    expect(
      inferFindFoodQuery({
        parentToolReason: 'Find sushi in Seattle on Yelp',
      })
    ).toBe('sushi');
  });
});
