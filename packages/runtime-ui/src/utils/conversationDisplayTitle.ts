const GENERIC_TITLES = new Set([
  '',
  'session',
  'untitled',
  'untitled task',
  'untitled chat',
  'chat',
  'new chat',
  'chat session task',
  'active session',
]);

const SESSION_ID_TITLE_PATTERN = /^session\s+[0-9a-f]{6,}(?:-[0-9a-f]+)*$/i;
// Notification headings describe an event, not a persisted conversation title.
const REPLY_NOTIFICATION_TITLE_PATTERN = /^[^\r\n.!?]{1,80}\s+replied$/i;
const UUID_TITLE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const readTrimmedString = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

const TICKET_ID_PATTERN = /^[A-Z]{2,10}-\d+[A-Z0-9-]*$/;
const TASK_TITLE_PREFIX_PATTERN = /^([A-Z]{2,10}-\d+[A-Z0-9-]*)(?::|\s+-\s+|\s+)/;
const SHORT_ACRONYM_PATTERN = /^[A-Z]{2,5}$/;

const isPreservedTitleToken = (word: string): boolean =>
  TICKET_ID_PATTERN.test(word) || SHORT_ACRONYM_PATTERN.test(word);

const isTitleCasedWord = (word: string): boolean => {
  if (!/[A-Za-z]/.test(word) || isPreservedTitleToken(word)) {
    return true;
  }
  return /^[A-Z](?:[a-z]+(?:'[a-z]+)?)?$/.test(word);
};

export const softenConversationTitleCaps = (title?: string | null): string => {
  const trimmed = title?.trim() ?? '';
  if (!trimmed) {
    return '';
  }
  const words = trimmed.split(/\s+/);
  const letters = trimmed.replace(/[^A-Za-z]/g, '');
  const isAllCaps = letters.length >= 8 && letters === letters.toUpperCase();
  const isTitleCase = words.length >= 3 && words.every(isTitleCasedWord);
  if (!isAllCaps && !isTitleCase) {
    return trimmed;
  }
  return words
    .map((word, index) => {
      if (TICKET_ID_PATTERN.test(word) || (!isAllCaps && SHORT_ACRONYM_PATTERN.test(word))) {
        return word;
      }
      const lower = word.toLowerCase();
      if (index === 0) {
        return lower.charAt(0).toUpperCase() + lower.slice(1);
      }
      return lower;
    })
    .join(' ');
};

const CONTINUATION_TITLE_PATTERN =
  /^(?:continue\b|resume on the\b|you are continuing\b|acknowledge this continuation\b|continuation-e2e-)/i;
const INTERNAL_BROWSER_ACTION_TITLE_PATTERN =
  /^(?:p1_browser(?:\s|$)|(?:🖱️\s*)?clicked(?:\s+selector\b|\s+at\b|\s+\d+(?:\s+\d+)*\b|\s*\()|(?:debug|debugger)\s*:)/i;

// Automatic retry and todo follow-up notes the device sends itself ("Hint: Your
// last turn failed…"). They are not something a person asked for, so they never
// name a chat.
const AGENT_HINT_TITLE_PATTERN = /^Hint:\s/;
const REMOUNT_PREVIEW = /^SYNCED PROJECT MOVED:\s+The synced project was reopened at /;

export const isAgentHintTitle = (title?: string | null): boolean =>
  AGENT_HINT_TITLE_PATTERN.test(title?.trim() ?? '');

export const isContinuationConversationTitle = (title?: string | null): boolean =>
  CONTINUATION_TITLE_PATTERN.test(title?.trim() ?? '');

export const isInternalBrowserActionTitle = (title?: string | null): boolean =>
  INTERNAL_BROWSER_ACTION_TITLE_PATTERN.test(title?.trim() ?? '');

export const isGenericConversationTitle = (title?: string | null): boolean => {
  const normalized = title?.trim() ?? '';
  if (!normalized) {
    return true;
  }
  const lower = normalized.toLowerCase();
  if (
    GENERIC_TITLES.has(lower) ||
    lower.startsWith('chat with ') ||
    lower.startsWith('message context (attribution;') ||
    REMOUNT_PREVIEW.test(normalized) ||
    isContinuationConversationTitle(normalized) ||
    isAgentHintTitle(normalized) ||
    isInternalBrowserActionTitle(normalized)
  ) {
    return true;
  }
  return SESSION_ID_TITLE_PATTERN.test(normalized) || UUID_TITLE_PATTERN.test(normalized);
};

// Older native previews can contain the entire invocation after a project
// remount. A truncated catalogue row may end inside the notice or attribution.
const visibleTitleText = (message?: string | null): string => {
  let visible = readTrimmedString(message);
  if (REMOUNT_PREVIEW.test(visible)) {
    visible = visible.replace(/\r\n/g, '\n');
    const end = visible.indexOf('\n\n');
    if (end < 0) return '';
    visible = visible.slice(end + 2);
    if (visible.startsWith('ATTACHMENT CONTEXT:')) {
      const filesEnd = visible.indexOf('\n\n');
      if (filesEnd < 0) return '';
      visible = visible.slice(filesEnd + 2);
    }
  }
  if (visible.startsWith('Message context (attribution; manager authority is scoped):')) {
    const boundary = visible.indexOf('\n\n');
    const footer = 'Do not confuse the sender with the original requester. Unknown sender identity must not be inferred from the requester or device account.';
    if (boundary < 0 || boundary > 600000 || !visible.endsWith(footer, boundary)) return '';
    visible = visible.slice(boundary + 2);
  }
  return visible;
};

export const extractTaskTitleFromMessage = (message?: string | null): string => {
  const raw = readTrimmedString(message);
  if (!raw) {
    return '';
  }

  const taskTitleMatch = raw.match(/^Task title:\s*(.+)$/im);
  const explicitTaskMatch = raw.match(/^Task:\s*(.+)$/im);
  const userRequestMatch = raw.match(
    /(?:^|\n)User Request:\s*\n([\s\S]+?)(?:\n\n(?:Respond with|Task title:|Continue the conversation|Use a clear title)|$)/i
  );
  const candidate = (
    taskTitleMatch?.[1]?.trim() ||
    explicitTaskMatch?.[1]?.trim() ||
    userRequestMatch?.[1]?.trim() ||
    ''
  )
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean);

  if (!candidate) {
    return '';
  }
  return candidate.length > 96 ? `${candidate.slice(0, 93).trim()}...` : candidate;
};

const INTERNAL_TASK_INSTRUCTION_LINE =
  /^\s*(?:BACKGROUND TASK EXECUTION|PROOF RECOVERY|CLARIFICATION POLICY|IMPORTANT TASK EXECUTION INSTRUCTION):[^\r\n]*(?:\r?\n|$)/gim;

const TASK_LAUNCH_BOILERPLATE_LINE =
  /^(?:you are being invoked(?: via)?|you are continuing an existing chat|answer the request below|respond with the best possible answer|continue the conversation naturally|use this task title, description|please complete this task end to end|this message is the actual user task|do not merely acknowledge readiness|attached context files:|task tags:|use a clear title)/i;

export const resolveDisplayUserRequestText = (message?: string | null): string => {
  const raw = readTrimmedString(message);
  if (!raw) {
    return '';
  }
  const userRequestMatch = raw.match(
    /(?:^|\n)User Request:\s*\n([\s\S]+?)(?:\n\n(?:Respond with|Task title:|Continue the conversation|Use a clear title)|$)/i
  );
  const requestFromSection = userRequestMatch?.[1]?.trim() ?? '';
  const taskTitle = extractTaskTitleFromMessage(raw);
  const looksLikeTaskLaunch = /(?:^|\n)(?:Task title:|User Request:)/i.test(raw);
  const leadingSource =
    raw
      .replace(INTERNAL_TASK_INSTRUCTION_LINE, '')
      .split(/\n(?:Task title:|Task tags:|User Request:)/i)[0] ?? '';
  const leading = leadingSource
    .split(/\r?\n/)
    .filter(line => !TASK_LAUNCH_BOILERPLATE_LINE.test(line.trim()))
    .join('\n')
    .trim();
  const request = requestFromSection || leading;
  if (request && /^ui:/i.test(request) && !looksLikeTaskLaunch) {
    return '';
  }
  if (request && taskTitle && !request.toLowerCase().includes(taskTitle.toLowerCase())) {
    return `${taskTitle}\n\n${request}`;
  }
  if (request) {
    return request;
  }
  if (taskTitle) {
    return taskTitle;
  }
  if (
    /^you are being invoked/i.test(raw) ||
    /^background task execution/i.test(raw) ||
    /^you are continuing an existing chat/i.test(raw) ||
    /^ui:/i.test(raw)
  ) {
    return '';
  }
  return raw;
};

export const buildTitleFromMessage = (message?: string | null): string => {
  const visible = visibleTitleText(message);
  const fromTask = extractTaskTitleFromMessage(visible);
  if (fromTask) {
    return fromTask;
  }
  const normalized = visible.replace(/\s+/g, ' ').trim();
  if (!normalized || isAgentHintTitle(normalized)) {
    return '';
  }
  const withoutPunctuation = normalized.replace(/[.!?]+$/g, '').trim();
  const words = withoutPunctuation.split(' ').filter(Boolean).slice(0, 8);
  if (words.length === 0) {
    return '';
  }
  const title = words.join(' ');
  const capitalized = title.charAt(0).toUpperCase() + title.slice(1);
  return capitalized.length > 72 ? `${capitalized.slice(0, 69).trim()}...` : capitalized;
};

export type ConversationDisplayTitleInput = {
  /** Fresh task metadata read in the authorized chat scope. */
  persistedTaskTitle?: string | null;
  title?: string | null;
  sessionContext?: unknown;
  /** Canonical hydrated messages, used only when a notification/placeholder title has no name. */
  messages?: ReadonlyArray<{ role: string; content?: unknown }> | null;
  taskId?: string | null;
  fallback?: string | null;
};

const readAuthoritativeTaskTitle = (sessionContext: unknown): string => {
  const context = asRecord(sessionContext);
  if (!context) {
    return '';
  }
  const task = asRecord(context.task);
  return (
    readTrimmedString(context.taskTitle) ||
    readTrimmedString(context.taskName) ||
    readTrimmedString(task?.title) ||
    readTrimmedString(task?.name)
  );
};

const readMessageDerivedTitle = (sessionContext: unknown): string => {
  const context = asRecord(sessionContext);
  if (!context) {
    return '';
  }
  return (
    buildTitleFromMessage(readTrimmedString(context.firstUserMessage)) ||
    buildTitleFromMessage(readTrimmedString(context.recentPreviewFirstMessage))
  );
};

const readContextTaskLabel = (sessionContext: unknown, taskId?: string | null): string => {
  const context = asRecord(sessionContext);
  const task = asRecord(context?.task);
  return (
    readTrimmedString(context?.ticketId) ||
    readTrimmedString(context?.ticket_id) ||
    readTrimmedString(task?.ticketId) ||
    readTrimmedString(task?.ticket_id) ||
    readTrimmedString(taskId) ||
    readTrimmedString(context?.taskId) ||
    readTrimmedString(context?.task_id) ||
    readTrimmedString(task?.id) ||
    readTrimmedString(task?.taskId)
  );
};

export const formatTaskConversationTitle = (taskLabel: string, title: string): string => {
  const normalizedLabel = taskLabel.trim();
  const normalizedTitle = title.trim();
  if (!normalizedTitle) {
    return normalizedTitle;
  }
  if (normalizedLabel) {
    const prefixedTitlePattern = new RegExp(
      `^${normalizedLabel.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')}(?::|\\s+-\\s+|\\s+)`,
      'i'
    );
    if (prefixedTitlePattern.test(normalizedTitle)) {
      return normalizedTitle.replace(prefixedTitlePattern, '').trim();
    }
  }
  return normalizedTitle.replace(TASK_TITLE_PREFIX_PATTERN, '').trim();
};

export const taskLabelFromConversationTitle = (title?: string | null): string =>
  title?.trim().match(TASK_TITLE_PREFIX_PATTERN)?.[1] ?? '';

const readDisplayTitle = (value: unknown): string => {
  const title = readTrimmedString(value);
  return REMOUNT_PREVIEW.test(title) ? buildTitleFromMessage(title) : title;
};

export const resolveConversationDisplayTitle = (
  input: ConversationDisplayTitleInput
): { title: string; hasExplicitTitle: boolean } => {
  const context = asRecord(input.sessionContext);
  const candidateTitle = readDisplayTitle(input.title);
  const hasNamedTitleSource = context?.titleSource === 'explicit' || context?.titleSource === 'agent';
  const isNotificationHeading =
    context?.titleSource !== 'explicit' &&
    (context?.__aglitPlaceholderSnapshot === true ||
      REPLY_NOTIFICATION_TITLE_PATTERN.test(candidateTitle));
  const isDefaultTitle = !hasNamedTitleSource && /^(?:aglit ai|assistant)$/i.test(candidateTitle);
  const rawTitle = isNotificationHeading || isDefaultTitle ? '' : candidateTitle;
  const taskLabel = readContextTaskLabel(input.sessionContext, input.taskId);
  const taskTitle =
    readTrimmedString(input.persistedTaskTitle) || readAuthoritativeTaskTitle(input.sessionContext);
  const firstUserMessage = input.messages?.find(message =>
    message.role === 'user' && typeof message.content === 'string' && message.content.trim()
  )?.content;
  const messageTitle =
    readMessageDerivedTitle(input.sessionContext) ||
    buildTitleFromMessage(typeof firstUserMessage === 'string' ? firstUserMessage : '');
  const resolveTitle = (title: string): string =>
    softenConversationTitleCaps(formatTaskConversationTitle(taskLabel, title));

  if (taskTitle && !isGenericConversationTitle(taskTitle)) {
    return { title: resolveTitle(taskTitle), hasExplicitTitle: true };
  }

  const explicitTitle = context?.titleSource === 'explicit' ||
    (context?.titleSource === 'agent' && !isGenericConversationTitle(rawTitle)) ? rawTitle : '';
  if (explicitTitle) {
    return { title: resolveTitle(explicitTitle), hasExplicitTitle: true };
  }

  // The summary title is the persisted chat title. Preview fields exist to describe
  // conversation content and must not rename an ordinary chat as new messages arrive.
  // Task records still own the title when they have an authoritative name above.
  if (rawTitle && !isGenericConversationTitle(rawTitle)) {
    return {
      title: resolveTitle(rawTitle),
      hasExplicitTitle: false,
    };
  }

  if (messageTitle && !isGenericConversationTitle(messageTitle)) {
    return {
      title: resolveTitle(messageTitle),
      hasExplicitTitle: Boolean(taskLabel),
    };
  }

  const fallback = readDisplayTitle(input.fallback);
  if (fallback && !isGenericConversationTitle(fallback)) {
    return {
      title: resolveTitle(fallback),
      hasExplicitTitle: Boolean(taskLabel),
    };
  }

  return { title: '', hasExplicitTitle: false };
};
