/** A completed turn can reject a queued steer before accepting any input.
 * Only that exact native rejection is safe to hand back to the queue owner;
 * transport failures remain uncertain and must never trigger replay. */
async function submitCodexFollowUp(harness, input) {
  try { return await harness.submit(input); }
  catch (error) {
    if (input.turnId && error?.code === -32600 && error.message === 'no active turn to steer') return null;
    throw error;
  }
}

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
    if (threadId && response.thread.id !== threadId || resume?.path && response.thread.path !== resume.path) {
      throw new Error('Codex resumed a different original thread or rollout');
    }
    return response;
  }

  async submit({ threadId, turnId, input, clientUserMessageId, additionalContext, model, effort }, onLateResult) {
    // A steer acknowledgement is only enqueueing, not a durable user-message receipt.
    // Outbox owners still wait for the matching native item before acknowledging it.
    const response = await this.request(turnId ? 'turn/steer' : 'turn/start', {
      threadId,
      ...(turnId ? { expectedTurnId: turnId } : {}),
      ...(!turnId && model ? { model } : {}),
      ...(!turnId && effort ? { effort } : {}),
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

  async readThread(threadId, options = {}) {
    const result = await this.request('thread/read', { threadId, includeTurns: options.includeTurns === true });
    if (result?.thread?.id !== threadId) throw new Error('Codex returned a different thread');
    return result;
  }

  listTurns(threadId, options = {}) {
    return this.request('thread/turns/list', { ...options, threadId });
  }

  listItems(threadId, options = {}) {
    return this.request('thread/items/list', { ...options, threadId });
  }

  listTimeline(threadId, options = {}) {
    return this.request('thread/timeline/list', { ...options, threadId });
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

/** One native question boundary for every transport. IDs correlate; the host callback owns authorization. */
function validateCodexUserInputRequest(params, { threadId, turnId }) {
  const object = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key));
  const text = value => typeof value === 'string' && value.length > 0;
  if (!object(params, ['threadId', 'turnId', 'itemId', 'isBlocking', 'autoResolutionMs', 'questions']) ||
      params.threadId !== threadId || params.turnId !== turnId || !text(params.itemId) ||
      typeof params.isBlocking !== 'boolean' ||
      (params.autoResolutionMs != null && (!Number.isSafeInteger(params.autoResolutionMs) || params.autoResolutionMs < 0)) ||
      !Array.isArray(params.questions) || !params.questions.length) throw Error('Invalid native user input request');
  const ids = new Set();
  for (const question of params.questions) {
    if (!object(question, ['id', 'header', 'question', 'isOther', 'isSecret', 'options']) ||
        !text(question.id) || ids.has(question.id) || !text(question.header) || !text(question.question) ||
        ['isOther', 'isSecret'].some(key => question[key] !== undefined && typeof question[key] !== 'boolean') ||
        (question.options != null && (!Array.isArray(question.options) || question.options.some(option =>
          !object(option, ['label', 'description']) || !text(option.label) || typeof option.description !== 'string'))))
      throw Error('Invalid native user input question');
    ids.add(question.id);
  }
  return params;
}

function validateCodexUserInputResponse(params, response) {
  const object = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key));
  const ids = new Set(params.questions.map(question => question.id));
  if (!object(response, ['answers']) || !object(response.answers, [...ids]) ||
      Object.values(response.answers).some(answer => !object(answer, ['answers']) ||
        !Array.isArray(answer.answers) || answer.answers.some(value => typeof value !== 'string')))
    throw Error('Invalid native user input response');
  return response;
}

async function resolveCodexUserInput(params, { threadId, turnId, signal, request }) {
  validateCodexUserInputRequest(params, { threadId, turnId });
  if (signal.aborted) throw Error('Native user input cancelled');
  const response = await request(params, signal);
  if (signal.aborted) throw Error('Native user input cancelled');
  return validateCodexUserInputResponse(params, response);
}

/** Display-only transcript entries. Secret answers never enter durable history. */
function codexUserInputHistory(request, answers, resource) {
  let content = answers === undefined
    ? request.questions.map(question => question.question).join('\n\n')
    : request.questions.map(question => {
        const values = question.isSecret ? '[Hidden answer]' : (answers[question.id]?.answers ?? []).join(', ');
        return request.questions.length > 1 ? `${question.header}: ${values}` : values;
      }).join('\n\n');
  if (answers === undefined && resource && !content.includes('/session-resources/')) {
    content += `\n\n[${resource.label}](${resource.uri})`;
  }
  return { role: answers === undefined ? 'assistant' : 'user', content,
    metadata: { source: 'native_user_input', excludeFromLLM: true,
      nativeUserInputItemId: request.itemId, nativeThreadId: request.threadId,
      nativeTurnId: request.turnId,
      messageId: `native-input:${request.threadId}:${request.turnId}:${request.itemId}:${answers === undefined ? 'question' : 'answer'}` } };
}

module.exports = { CodexAdapter, codexTextInput, resolveCodexUserInput, submitCodexFollowUp,
  validateCodexUserInputRequest, validateCodexUserInputResponse, codexUserInputHistory };
