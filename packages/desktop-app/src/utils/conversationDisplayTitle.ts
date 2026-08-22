const GENERIC_TITLES = new Set([
  '',
  'session',
  'untitled',
  'untitled task',
  'untitled chat',
  'chat session task',
  'active session',
]);

const SESSION_ID_TITLE_PATTERN = /^session\s+[0-9a-f]{6,}(?:-[0-9a-f]+)*$/i;
const UUID_TITLE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const readTrimmedString = (value: unknown): string =>
  typeof value === 'string' ? value.trim() : '';

export const isGenericConversationTitle = (title?: string | null): boolean => {
  const normalized = title?.trim() ?? '';
  if (!normalized) {
    return true;
  }
  const lower = normalized.toLowerCase();
  if (GENERIC_TITLES.has(lower) || lower.startsWith('chat with ')) {
    return true;
  }
  return SESSION_ID_TITLE_PATTERN.test(normalized) || UUID_TITLE_PATTERN.test(normalized);
};

export const extractTaskTitleFromMessage = (message?: string | null): string => {
  const raw = typeof message === 'string' ? message.trim() : '';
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

const truncateDisplayText = (value: string, maxLength = 800): string => {
  const cleaned = value.replace(/\s+/g, ' ').trim();
  if (!cleaned) {
    return '';
  }
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength - 3).trim()}...` : cleaned;
};

export const resolveDisplayUserRequestText = (message?: string | null): string => {
  const raw = typeof message === 'string' ? message.trim() : '';
  if (!raw) {
    return '';
  }
  const userRequestMatch = raw.match(
    /(?:^|\n)User Request:\s*\n([\s\S]+?)(?:\n\n(?:Respond with|Task title:|Continue the conversation|Use a clear title)|$)/i
  );
  const requestFromSection = truncateDisplayText(userRequestMatch?.[1] ?? '');
  const taskTitle = extractTaskTitleFromMessage(raw);
  const looksLikeTaskLaunch = /(?:^|\n)(?:Task title:|User Request:)/i.test(raw);
  const leadingSource =
    raw
      .replace(INTERNAL_TASK_INSTRUCTION_LINE, '')
      .split(/\n(?:Task title:|Task tags:|User Request:)/i)[0] ?? '';
  const leading = truncateDisplayText(
    leadingSource
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(line => line && !TASK_LAUNCH_BOILERPLATE_LINE.test(line))
      .join('\n')
  );
  const request = requestFromSection || leading;
  if (request && /^ui:/i.test(request) && !looksLikeTaskLaunch) {
    return '';
  }
  if (request && taskTitle && !request.toLowerCase().includes(taskTitle.toLowerCase())) {
    return truncateDisplayText(`${taskTitle}\n\n${request}`, 800);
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
  return truncateDisplayText(raw);
};

export const buildTitleFromMessage = (message?: string | null): string => {
  const fromTask = extractTaskTitleFromMessage(message);
  if (fromTask) {
    return fromTask;
  }
  const normalized = message?.replace(/\s+/g, ' ').trim() ?? '';
  if (!normalized) {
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
  title?: string | null;
  sessionContext?: unknown;
  taskId?: string | null;
  fallback?: string | null;
};

const readContextTitleCandidate = (sessionContext: unknown): string => {
  const context = asRecord(sessionContext);
  if (!context) {
    return '';
  }
  const task = asRecord(context.task);
  return (
    readTrimmedString(context.taskTitle) ||
    readTrimmedString(context.taskName) ||
    readTrimmedString(task?.title) ||
    readTrimmedString(task?.name) ||
    extractTaskTitleFromMessage(readTrimmedString(context.firstUserMessage)) ||
    extractTaskTitleFromMessage(readTrimmedString(context.recentPreviewFirstMessage)) ||
    buildTitleFromMessage(readTrimmedString(context.firstUserMessage)) ||
    buildTitleFromMessage(readTrimmedString(context.recentPreviewFirstMessage)) ||
    buildTitleFromMessage(readTrimmedString(context.recentPreviewLatestMessage))
  );
};

export const resolveConversationDisplayTitle = (
  input: ConversationDisplayTitleInput
): { title: string; hasExplicitTitle: boolean } => {
  const context = asRecord(input.sessionContext);
  const rawTitle = readTrimmedString(input.title);
  const explicitTitle =
    context?.titleSource === 'explicit' && !isGenericConversationTitle(rawTitle) ? rawTitle : '';
  if (explicitTitle) {
    return { title: explicitTitle, hasExplicitTitle: true };
  }

  const contextTitle = readContextTitleCandidate(input.sessionContext);
  if (contextTitle && !isGenericConversationTitle(contextTitle)) {
    return { title: contextTitle, hasExplicitTitle: Boolean(input.taskId?.trim()) };
  }

  if (rawTitle && !isGenericConversationTitle(rawTitle)) {
    return { title: rawTitle, hasExplicitTitle: Boolean(input.taskId?.trim()) };
  }

  const fallback = readTrimmedString(input.fallback);
  if (fallback && !isGenericConversationTitle(fallback)) {
    return { title: fallback, hasExplicitTitle: false };
  }

  return { title: '', hasExplicitTitle: false };
};
