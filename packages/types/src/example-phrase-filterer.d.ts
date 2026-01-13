import type { P1AgentExamplePhrase as AgentExamplePhrase } from './generated/tool-schemas';
export type ExamplePhraseWithTags = AgentExamplePhrase & {
  tags?: string[];
};
type MaybeExamplePhrase = ExamplePhraseWithTags | string | null | undefined;
export declare const normalizeExamplePhrase: (
  input: MaybeExamplePhrase
) => ExamplePhraseWithTags | null;
export declare const normalizeExamplePhraseList: (
  phrases?: MaybeExamplePhrase[] | null
) => ExamplePhraseWithTags[];
export declare const filterExamplePhrasesByTags: (
  phrases: ReadonlyArray<ExamplePhraseWithTags>,
  tagFilter?: string | string[] | null
) => ExamplePhraseWithTags[];
export declare const examplePhrasesToStrings: (
  phrases: ReadonlyArray<ExamplePhraseWithTags>
) => string[];
export {};
