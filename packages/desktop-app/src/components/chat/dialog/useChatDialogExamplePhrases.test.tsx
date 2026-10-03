import { renderHook } from '@testing-library/react';

import {
  resolveChatInputPlaceholder,
  resolveChatInputPlaceholderHints,
} from '../shared/chatInputPlaceholder';
import { useChatDialogExamplePhrases } from './useChatDialogExamplePhrases';

it('uses loaded manager metadata for composer hints and updates when the employee changes', () => {
  const { result, rerender } = renderHook(
    ({ resolvedAgent }) =>
      useChatDialogExamplePhrases({ resolvedAgent, examplePhraseTagFilter: 'hero' }),
    {
      initialProps: {
        resolvedAgent: {
          examplePhrases: [
            {
              phrase: 'Get the team to fix this issue and show me the verified result.',
              tags: ['hero'],
            },
            { phrase: 'What is everyone working on, and when will it be done?', tags: ['hero'] },
            { phrase: 'Generate a proactive request', tags: ['proactive'] },
          ],
        },
      },
    }
  );
  const hints = resolveChatInputPlaceholderHints(result.current.examplePhrases);
  expect(hints).toEqual([
    'Get the team to fix this issue and show me the verified result.',
    'What is everyone working on, and when will it be done?',
  ]);
  expect(resolveChatInputPlaceholder({ rotatingPlaceholder: hints[0] })).toBe(hints[0]);
  rerender({
    resolvedAgent: { examplePhrases: [{ phrase: 'Review this change.', tags: ['hero'] }] },
  });
  expect(resolveChatInputPlaceholderHints(result.current.examplePhrases)).toEqual([
    'Review this change.',
  ]);
});

it('retains valid loaded examples when the requested tag is absent', () => {
  const { result } = renderHook(() =>
    useChatDialogExamplePhrases({
      resolvedAgent: { examplePhrases: [{ phrase: 'Review the team progress.' }] },
      examplePhraseTagFilter: 'hero',
    })
  );
  expect(result.current.examplePhrases).toEqual(['Review the team progress.']);
});
