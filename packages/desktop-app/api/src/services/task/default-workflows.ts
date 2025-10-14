import {
  DEFAULT_WORKFLOW_CONTEXT_ENV,
  Task,
  TaskActionNode,
  TaskId,
  TaskSequenceEdge,
  TimeBasedTrigger,
} from '@aglit-ai/types';

const TEXT_MESSAGE_WORKFLOW_ID = 'workflow-text-message-monitor' as TaskId;
const LINKEDIN_RECRUITER_WORKFLOW_ID = 'workflow-linkedin-recruiter-monitor' as TaskId;

function thirtyMinuteTrigger(timezone: string = 'UTC'): TimeBasedTrigger {
  const today = new Date().toISOString().slice(0, 10);

  return {
    type: 'time',
    frequency: 'custom',
    startDate: today,
    timeOfDay: '00:00',
    timezone,
    cronExpression: '*/30 * * * *',
  };
}

function buildTextMessageWorkflow(timestamp: string): Task {
  const unreadCountScript = [
    'set totalUnread to 0',
    'tell application "Messages"',
    '  repeat with c in chats',
    '    set totalUnread to totalUnread + (unread message count of c)',
    '  end repeat',
    'end tell',
    'return totalUnread',
  ].join('\n');

  const noUnreadScript = [
    'set nowISO to do shell script "date -u +%Y-%m-%dT%H:%M:%SZ"',
    'return "No unread messages detected at " & nowISO',
  ].join('\n');

  const textMessageNodes: TaskActionNode[] = [
    {
      id: 'check-unread-imessage',
      type: 'call-tool',
      label: 'Check unread Messages threads',
      description: 'Run an AppleScript to count unread Messages conversations.',
      config: {
        toolId: '1p_apple_execute_applescript',
        arguments: {
          script: unreadCountScript,
          returnType: 'number',
          timeout: 10000,
        },
        resultKey: 'unreadMessages',
        injectWorkflowContext: true,
        contextEnvironmentVariable: DEFAULT_WORKFLOW_CONTEXT_ENV,
        metadata: {
          category: 'messages',
        },
      },
    },
    {
      id: 'check-unread-condition',
      type: 'condition',
      label: 'Any unread messages?',
      description:
        'Determines whether any unread Messages conversations were detected.',
      config: {
        script: {
          language: 'javascript',
          source: [
            `const raw = process.env.${DEFAULT_WORKFLOW_CONTEXT_ENV} || '{}'`,
            'let context',
            'try {',
            '  context = JSON.parse(raw)',
            '} catch (error) {',
            '  console.warn("Failed to parse workflow context:", error)',
            '  return false',
            '}',
            'const unreadResult =',
            "  context?.results?.unreadMessages?.result ??",
            "  context?.results?.unreadMessages?.structuredContent ??",
            "  context?.nodes?.['check-unread-imessage']?.result ??",
            "  context?.nodes?.['check-unread-imessage']?.outputs ??",
            '  0',
            'const unreadCount = Array.isArray(unreadResult)',
            '  ? Number(unreadResult[0])',
            '  : Number(unreadResult)',
            'if (!Number.isFinite(unreadCount)) {',
            '  return false',
            '}',
            'return unreadCount > 0',
          ].join('\n'),
          environmentVariable: DEFAULT_WORKFLOW_CONTEXT_ENV,
          timeoutMs: 2000,
        },
        expectedResult: 'boolean',
        contextEnvironmentVariable: DEFAULT_WORKFLOW_CONTEXT_ENV,
        metadata: {
          trueBranchLabel: 'Unread found',
          falseBranchLabel: 'No unread',
        },
      },
    },
    {
      id: 'draft-imessage-reply',
      type: 'ask-llm',
      label: 'Draft a text response',
      description:
        'Ask the Executive Assistant to prepare a draft reply summarising unread Messages threads.',
      config: {
        agentId: 'executive-assistant-default',
        promptTemplate: [
          'You are preparing a draft SMS/iMessage reply for Allen.',
          'Unread Messages conversations have been detected by the workflow under the result key `unreadMessages`.',
          '1. Briefly list each conversation with the sender and unread count if available.',
          '2. Propose a concise, friendly response that Allen could send. Keep it to a couple of sentences.',
          '3. Do **not** send the message. Mark clearly that this is a draft.',
          '',
          'If the workflow context contains additional metadata for each conversation, incorporate it into the summary before drafting the reply.',
        ].join('\n'),
        inputVariables: [],
        handoffStrategy: 'append-to-chat',
      },
    },
    {
      id: 'log-no-unread-messages',
      type: 'call-tool',
      label: 'Log no unread messages',
      description: 'Record that no unread Messages conversations were found.',
      config: {
        toolId: '1p_apple_execute_applescript',
        arguments: {
          script: noUnreadScript,
          returnType: 'string',
          timeout: 5000,
        },
        resultKey: 'noUnreadMessagesLog',
        injectWorkflowContext: true,
        contextEnvironmentVariable: DEFAULT_WORKFLOW_CONTEXT_ENV,
      },
    },
  ];

  const edges: TaskSequenceEdge[] = [
    {
      from: 'check-unread-imessage',
      to: 'check-unread-condition',
    },
    {
      from: 'check-unread-condition',
      to: 'draft-imessage-reply',
      conditionOutcome: 'true',
    },
    {
      from: 'check-unread-condition',
      to: 'log-no-unread-messages',
      conditionOutcome: 'false',
    },
  ];

  return {
    id: TEXT_MESSAGE_WORKFLOW_ID,
    name: 'Monitor unread Messages and draft reply',
    description:
      'Every 30 minutes check for unread Messages conversations. When new messages exist, draft a possible response with the Executive Assistant.',
    categories: ['Messaging', 'Automation'],
    status: 'paused',
    trigger: thirtyMinuteTrigger(),
    sequence: {
      nodes: textMessageNodes,
      edges,
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    lastRunAt: undefined,
    nextRunAt: undefined,
  };
}

function buildLinkedInRecruiterWorkflow(timestamp: string): Task {
  const noRecruiterScript = [
    'set nowISO to do shell script "date -u +%Y-%m-%dT%H:%M:%SZ"',
    'return "No recruiter emails detected at " & nowISO',
  ].join('\n');

  const linkedInNodes: TaskActionNode[] = [
    {
      id: 'fetch-likely-recruiter-email',
      type: 'call-tool',
      label: 'Search for recruiter outreach',
      description:
        'Query Gmail for unread messages that look like recruiter outreach or LinkedIn opportunities.',
      config: {
        toolId: '1p_google_gmail_list_messages',
        arguments: {
          query:
            'is:unread (subject:(opportunity OR role OR position OR opening) OR from:(linkedin.com OR talent OR recruiter)) newer_than:2d',
          maxResults: 10,
        },
        resultKey: 'recruiterEmailSearch',
        injectWorkflowContext: true,
        contextEnvironmentVariable: DEFAULT_WORKFLOW_CONTEXT_ENV,
        metadata: {
          queryType: 'recruiter-screen',
        },
      },
    },
    {
      id: 'confirm-recruiter-intent',
      type: 'condition',
      label: 'Is this recruiter outreach?',
      description:
        'Analyse the unread messages to decide if any appear to be new recruiter outreach that needs a response.',
      config: {
        script: {
          language: 'javascript',
          source: [
            `const raw = process.env.${DEFAULT_WORKFLOW_CONTEXT_ENV} || '{}'`,
            'let context',
            'try {',
            '  context = JSON.parse(raw)',
            '} catch (error) {',
            '  console.warn("Failed to parse workflow context:", error)',
            '  return false',
            '}',
            'const result =',
            "  context?.results?.recruiterEmailSearch?.result ??",
            "  context?.results?.recruiterEmailSearch?.structuredContent ??",
            "  context?.nodes?.['fetch-likely-recruiter-email']?.result ??",
            "  context?.nodes?.['fetch-likely-recruiter-email']?.structuredContent ??",
            '  []',
            'const messages = Array.isArray(result?.messages) ? result.messages : Array.isArray(result) ? result : []',
            'const keywords = [',
            "  'recruiter',",
            "  'talent',",
            "  'opportunity',",
            "  'role',",
            "  'opening',",
            "  'position',",
            "  'linkedin',",
            "  'hiring manager',",
            ']',
            'const flagged = messages.filter(msg => {',
            "  const subject = String(msg.subject || '').toLowerCase()",
            "  const snippet = String(msg.snippet || '').toLowerCase()",
            "  const from = String(msg.from || '').toLowerCase()",
            '  return keywords.some(keyword =>',
            '    subject.includes(keyword) || snippet.includes(keyword) || from.includes(keyword)',
            '  )',
            '})',
            'return flagged.length > 0',
          ].join('\n'),
          environmentVariable: DEFAULT_WORKFLOW_CONTEXT_ENV,
          timeoutMs: 3000,
        },
        expectedResult: 'boolean',
        contextEnvironmentVariable: DEFAULT_WORKFLOW_CONTEXT_ENV,
        metadata: {
          heuristic: 'keyword-match',
          notes:
            'Runner may choose to delegate to an LLM for nuanced classification and attach the verdict to the workflow context.',
        },
      },
    },
    {
      id: 'map-recruiter-messages',
      type: 'map',
      label: 'Iterate recruiter messages',
      description:
        'Loop through each recruiter-style email so downstream nodes can craft individual drafts.',
      config: {
        sourceKey: 'recruiterEmailSearch',
        sourcePath: 'structuredContent',
        itemContextKey: 'currentRecruiterEmail',
        metadata: {
          previewFields: ['subject', 'from', 'date'],
        },
      },
    },
    {
      id: 'draft-decline-email',
      type: 'ask-llm',
      label: 'Draft polite decline',
      description:
        "Ask the Executive Assistant to prepare a polite decline email that highlights the recruiter's startup in a positive light.",
      config: {
        agentId: 'executive-assistant-default',
        promptTemplate: [
          'You are preparing a draft reply to a recruiter outreach (likely sourced from LinkedIn).',
          'Use the workflow context result stored under `recruiterEmailSearch` to understand the sender, their company, and the message snippet.',
          'Focus on the currently mapped message stored under `currentRecruiterEmail`.',
          '',
          'Instructions:',
          '- Begin with a short acknowledgment summarising the opportunity.',
          '- Politely decline the opportunity while expressing appreciation.',
          "- Highlight one interesting aspect about their startup gleaned from the message (or from public context if provided).",
          '- Keep the tone gracious and professional.',
          '- Do **not** send the reply; clearly label the output as a draft.',
          '',
          'If multiple messages fit the criteria, focus on the most recent one and reference any available details in the summary before drafting.',
        ].join('\n'),
        inputVariables: [],
        handoffStrategy: 'append-to-chat',
      },
    },
    {
      id: 'log-no-recruiter-outreach',
      type: 'call-tool',
      label: 'Log that no recruiter outreach was found',
      description:
        'Record that no recruiter-style outreach emails were identified during this run.',
      config: {
        toolId: '1p_apple_execute_applescript',
        arguments: {
          script: noRecruiterScript,
          returnType: 'string',
          timeout: 5000,
        },
        resultKey: 'noRecruiterLog',
        injectWorkflowContext: true,
        contextEnvironmentVariable: DEFAULT_WORKFLOW_CONTEXT_ENV,
      },
    },
  ];

  const edges: TaskSequenceEdge[] = [
    {
      from: 'fetch-likely-recruiter-email',
      to: 'confirm-recruiter-intent',
    },
    {
      from: 'confirm-recruiter-intent',
      to: 'map-recruiter-messages',
      conditionOutcome: 'true',
    },
    {
      from: 'map-recruiter-messages',
      to: 'draft-decline-email',
    },
    {
      from: 'confirm-recruiter-intent',
      to: 'log-no-recruiter-outreach',
      conditionOutcome: 'false',
    },
  ];

  return {
    id: LINKEDIN_RECRUITER_WORKFLOW_ID,
    name: 'Monitor LinkedIn recruiter outreach',
    description:
      'Every 30 minutes scan unread emails for recruiter outreach and produce a polite decline draft.',
    categories: ['Email', 'Recruiting', 'Automation'],
    status: 'paused',
    trigger: thirtyMinuteTrigger(),
    sequence: {
      nodes: linkedInNodes,
      edges,
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    lastRunAt: undefined,
    nextRunAt: undefined,
  };
}

export function createDefaultWorkflows(timestamp: string = new Date().toISOString()): Task[] {
  return [buildTextMessageWorkflow(timestamp), buildLinkedInRecruiterWorkflow(timestamp)];
}

export const DEFAULT_WORKFLOW_IDS = {
  TEXT_MESSAGE: TEXT_MESSAGE_WORKFLOW_ID,
  LINKEDIN_RECRUITER: LINKEDIN_RECRUITER_WORKFLOW_ID,
} as const;
