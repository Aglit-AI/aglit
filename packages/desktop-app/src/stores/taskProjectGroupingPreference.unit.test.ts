/** @jest-environment jsdom */
import {
  persistTaskProjectGroupingPreference,
  readTaskProjectGroupingPreference,
} from './taskProjectGroupingPreference';

describe('Tasks project grouping preference', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    window.sessionStorage.clear();
  });

  it('defaults to grouped and restores both explicit user choices', () => {
    expect(readTaskProjectGroupingPreference()).toBe(true);
    persistTaskProjectGroupingPreference(false);
    expect(readTaskProjectGroupingPreference()).toBe(false);
    persistTaskProjectGroupingPreference(true);
    expect(readTaskProjectGroupingPreference()).toBe(true);
  });

  it('keeps unavailable storage from breaking Tasks navigation', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('unavailable');
    });
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('unavailable');
    });
    expect(readTaskProjectGroupingPreference()).toBe(true);
    expect(() => persistTaskProjectGroupingPreference(false)).not.toThrow();
  });
});
