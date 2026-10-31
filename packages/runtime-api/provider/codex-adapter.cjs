/** Portable app-server adapter. The caller owns transport, policy and durable delivery. */
class CodexAdapter {
  constructor(request) {
    this.request = request;
  }

  async openThread({ threadId, start, resume }) {
    // Resume never hydrates the entire audit log. An empty instruction string must
    // reach the provider unchanged so it can clear earlier configured instructions.
    const response = await this.request(threadId ? 'thread/resume' : 'thread/start',
      threadId ? { ...resume, threadId, excludeTurns: true } : start);
    if (typeof response?.thread?.id !== 'string' || !response.thread.id) {
      throw new Error('Codex did not create or resume a thread');
    }
    return response;
  }

  async submit({ threadId, turnId, input, clientUserMessageId }, onLateResult) {
    // A steer acknowledgement is only enqueueing, not a durable user-message receipt.
    // Outbox owners still wait for the matching native item before acknowledging it.
    const response = await this.request(turnId ? 'turn/steer' : 'turn/start', {
      threadId,
      ...(turnId ? { expectedTurnId: turnId } : {}),
      ...(clientUserMessageId !== undefined ? { clientUserMessageId } : {}),
      input,
    }, onLateResult);
    if (!turnId && (typeof response?.turn?.id !== 'string' || !response.turn.id)) {
      throw new Error('Codex did not start a turn');
    }
    return response;
  }

  interrupt(threadId, turnId) {
    return this.request('turn/interrupt', { threadId, turnId });
  }
}

/** Native text inputs stay separate from configured developer/base instructions. */
function codexTextInput(text) {
  return { type: 'text', text, text_elements: [] };
}

module.exports = { CodexAdapter, codexTextInput };
