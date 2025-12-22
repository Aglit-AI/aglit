import { describe, expect, it } from '@jest/globals';

import { flattenStructuredData } from './flattenStructuredData';

describe('flattenStructuredData', () => {
  it('flattens nested objects and arrays with prefixes', () => {
    // Ensure nested structures are emitted as dotted paths.
    const value = {
      user: {
        name: 'Aglit',
        tags: ['one', 'two'],
      },
      count: 3,
    };

    const lines = flattenStructuredData(value, 'root');

    expect(lines).toEqual(
      expect.arrayContaining([
        'root.user.name: Aglit',
        'root.user.tags[0]: one',
        'root.user.tags[1]: two',
        'root.count: 3',
      ])
    );
  });

  it('handles empty containers and nullish values', () => {
    // Empty arrays/objects should emit explicit markers.
    const value = { emptyArr: [], emptyObj: {}, nil: null, undef: undefined };
    const lines = flattenStructuredData(value, 'data');

    expect(lines).toEqual(
      expect.arrayContaining([
        'data.emptyArr: []',
        'data.emptyObj: {}',
        'data.nil: null',
        'data.undef: undefined',
      ])
    );
  });
});
