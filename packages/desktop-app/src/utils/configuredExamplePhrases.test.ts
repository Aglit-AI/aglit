import { normalizeExamplePhraseList } from '@aglit-ai/types';
import { collectConfiguredExamplePhraseStrings } from './configuredExamplePhrases';
import { ROOT_AGENT } from '../../api/src/services/agent/system/root-agent';

it('shows every configured phrase regardless of legacy tags', () => {
  expect(collectConfiguredExamplePhraseStrings([
    { phrase: 'Hero request', tags: ['hero'] },
    { phrase: 'Automatic request', tags: ['proactive'] },
    { phrase: 'Builder request', tags: ['agent_builder'] },
    'Plain request',
  ])).toEqual(['Hero request', 'Automatic request', 'Builder request', 'Plain request']);
});

it('uses one loaded configuration rather than injecting fallback examples', () => {
  expect(collectConfiguredExamplePhraseStrings(undefined, ['Configured'], ['Fallback']))
    .toEqual(['Configured']);
  expect(collectConfiguredExamplePhraseStrings([], ['Fallback'])).toEqual([]);
});

it('renders no hints for the shipped root agent while preserving other agents', () => {
  expect(collectConfiguredExamplePhraseStrings(ROOT_AGENT.examplePhrases, ['Fallback'])).toEqual([]);
  expect(collectConfiguredExamplePhraseStrings([{ phrase: 'Another agent request' }]))
    .toEqual(['Another agent request']);
});

it('drops legacy tags during normalization without dropping phrases', () => {
  expect(normalizeExamplePhraseList([
    { phrase: '  Request  ', tags: ['hero'] },
    { phrase: 'Request', tags: ['proactive'] },
    { phrase: 'Other', tags: ['builder'] },
  ])).toEqual([{ phrase: 'Request' }, { phrase: 'Other' }]);
});
