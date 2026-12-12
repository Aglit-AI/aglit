// Only normalize conversational framing. The field parsers still allow a fixed set of edits.
export function requestText(input: string) {
  return input.trim().replace(/\s+/g, ' ')
    .replace(/^(?:hey[, ]+)?(?:(?:can|could|would|will) you |i(?:'d| would) like (?:you )?to )?(?:please[, ]+)?/i, '')
    .replace(/[.!?]+$/, '').replace(/,? please$/i, '').trim();
}
