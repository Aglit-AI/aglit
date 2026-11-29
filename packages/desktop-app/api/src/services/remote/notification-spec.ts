export type ClarificationNotificationSpecV1 = {
  version: 1;
  destination: 'chat';
  actions: [{ kind: 'reply'; label: string }];
  suggestedReplies: string[];
};

export function createClarificationNotificationSpec(
  choices: readonly string[] | undefined
): ClarificationNotificationSpecV1 | undefined {
  if (!choices?.length || choices.length > 4 ||
      new Set(choices.map(choice => choice.normalize('NFC'))).size !== choices.length) {
    return undefined;
  }
  if (choices.some(choice =>
    !choice || choice.trim() !== choice || /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(choice) ||
    Buffer.byteLength(choice, 'utf8') > 48
  )) {
    return undefined;
  }
  return { version: 1, destination: 'chat', actions: [{ kind: 'reply', label: 'Reply' }], suggestedReplies: [...choices] };
}
