/** Portable app-server adapter. The caller owns transport, policy and durable delivery. */
class CodexAdapter {
  constructor(request) {
    this.request = request;
  }

  async openThread({ threadId, start, resume }) {
    // Preserve configured text, including explicit empty values, on resume.
    // The provider owns instruction application and the conversation audit log.
    const response = await this.request(threadId ? 'thread/resume' : 'thread/start',
      threadId ? { ...resume, threadId, excludeTurns: true } : start);
    if (typeof response?.thread?.id !== 'string' || !response.thread.id) {
      throw new Error('Codex did not create or resume a thread');
    }
    return response;
  }

  async submit({ threadId, turnId, input, clientUserMessageId, additionalContext }, onLateResult) {
    // A steer acknowledgement is only enqueueing, not a durable user-message receipt.
    // Outbox owners still wait for the matching native item before acknowledging it.
    const response = await this.request(turnId ? 'turn/steer' : 'turn/start', {
      threadId,
      ...(turnId ? { expectedTurnId: turnId } : {}),
      ...(clientUserMessageId !== undefined ? { clientUserMessageId } : {}),
      ...(additionalContext !== undefined ? { additionalContext } : {}),
      input,
    }, onLateResult);
    if (!turnId && (typeof response?.turn?.id !== 'string' || !response.turn.id)) {
      throw new Error('Codex did not start a turn');
    }
    return response;
  }

  listSkills(options = {}) {
    return this.request('skills/list', options);
  }

  setSkillEnabled(path, enabled) {
    if (typeof path !== 'string' || !path.trim() || typeof enabled !== 'boolean') {
      throw new Error('A skill path and explicit enabled flag are required');
    }
    return this.request('skills/config/write', { path, enabled });
  }

  listThreads(options = {}) {
    return this.request('thread/list', options);
  }

  async readThread(threadId) {
    const result = await this.request('thread/read', { threadId, includeTurns: false });
    if (result?.thread?.id !== threadId) throw new Error('Codex returned a different thread');
    return result;
  }

  listTurns(threadId, options = {}) {
    return this.request('thread/turns/list', { ...options, threadId });
  }

  listItems(threadId, options = {}) {
    return this.request('thread/items/list', { ...options, threadId });
  }

  renameThread(threadId, name) {
    return this.request('thread/name/set', { threadId, name });
  }

  archiveThread(threadId) {
    return this.request('thread/archive', { threadId });
  }

  unarchiveThread(threadId) {
    return this.request('thread/unarchive', { threadId });
  }

  deleteThread(threadId) {
    return this.request('thread/delete', { threadId });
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
