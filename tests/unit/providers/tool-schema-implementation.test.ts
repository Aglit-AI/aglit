import { getAllToolIds } from '@aglit-ai/types';
import { collectFirstPartyToolIds } from './tool-manifest';

describe('First-party tool schema coverage', () => {
  it('ensures every schema tool id has an implementation', () => {
    const schemaIds = getAllToolIds();
    const implementationIds = collectFirstPartyToolIds();
    const implementationSet = new Set(implementationIds);

    const missingImplementations = schemaIds
      .filter(id => !implementationSet.has(id))
      .sort();

    expect(missingImplementations).toEqual([]);
  });
});
