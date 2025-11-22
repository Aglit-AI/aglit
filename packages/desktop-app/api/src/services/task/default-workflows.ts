import {
  DEFAULT_WORKFLOW_CONTEXT_ENV,
  Task,
  TaskActionNode,
  TaskId,
  TaskSequenceEdge,
  TimeBasedTrigger,
} from '@aglit-ai/types';

const TEXT_REPLY_WORKFLOW_ID = 'workflow-text-reply-drafts' as TaskId;
const CALL_FOLLOWUP_WORKFLOW_ID = 'workflow-phone-call-followups' as TaskId;

const SANDBOX_AGENT_ID = 'sandbox-text-agent';

function hourlyTrigger(timezone: string = 'UTC'): TimeBasedTrigger {
  const today = new Date().toISOString().slice(0, 10);

  return {
    type: 'time',
    frequency: 'custom',
    startDate: today,
    timeOfDay: '00:00',
    timezone,
    cronExpression: '0 * * * *',
  };
}

function buildTextReplyWorkflow(timestamp: string): Task {
  const nodes: TaskActionNode[] = [
    {
      id: 'list-text-messages',
      type: 'call-tool',
      label: 'List text messages',
      description:
        'Use the Apple Messages listing tool to surface SMS/iMessage threads that need a response.',
      config: {
        toolId: 'p1_apple_list_messages',
        arguments: {
          limit: 12,
          includeOutgoing: false,
        },
        resultKey: 'textMessages',
        injectWorkflowContext: true,
        contextEnvironmentVariable: DEFAULT_WORKFLOW_CONTEXT_ENV,
        metadata: {
          source: 'messages',
        },
      },
    },
    {
      id: 'draft-text-replies',
      type: 'ask-llm',
      label: 'Draft text replies',
      description:
        'Generate friendly draft responses for the listed texts using the sandbox assistant.',
      config: {
        agentId: SANDBOX_AGENT_ID,
        promptTemplate: [
          'You are Allen’s texting assistant working inside a sandbox.',
          'The workflow result `textMessages` contains an array of conversations pulled from Apple Messages.',
          '',
          'For each message entry:',
          '- Summarise who the sender is (use `senderDisplayName`, fall back to `senderIdentifier` or participants).',
          '- Quote the most recent incoming message using `text`.',
          '- Draft a concise, friendly message Allen could send. Keep it under three sentences and match the sender’s tone when possible.',
          '- Highlight whether the thread appears urgent based on the message content or the sender.',
          '',
          'Return the drafts in a short bullet list or table so Allen can copy them easily.',
          'Never send the messages automatically—just provide suggested text.',
        ].join('\n'),
        inputVariables: [],
        handoffStrategy: 'append-to-chat',
      },
    },
  ];

  const edges: TaskSequenceEdge[] = [
    {
      from: 'list-text-messages',
      to: 'draft-text-replies',
    },
  ];

  return {
    id: TEXT_REPLY_WORKFLOW_ID,
    name: 'Draft replies for text messages',
    description: 'Every hour gather text conversations and draft sandbox-approved replies.',
    categories: ['Messaging', 'Personal'],
    status: 'paused',
    trigger: hourlyTrigger(),
    sequence: {
      nodes,
      edges,
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    lastRunAt: undefined,
    nextRunAt: undefined,
  };
}

function buildPhoneCallFollowupWorkflow(timestamp: string): Task {
  const nodes: TaskActionNode[] = [
    {
      id: 'list-phone-calls',
      type: 'call-tool',
      label: 'List phone calls',
      description: 'Collect phone calls with their status (missed, answered, outgoing).',
      config: {
        toolId: 'p1_apple_phone_list_calls',
        arguments: {
          limit: 20,
          includeAnswered: false,
          includeOutgoing: false,
        },
        resultKey: 'phoneCalls',
        injectWorkflowContext: true,
        contextEnvironmentVariable: DEFAULT_WORKFLOW_CONTEXT_ENV,
        metadata: {
          source: 'phone',
        },
      },
    },
    {
      id: 'draft-call-followups',
      type: 'ask-llm',
      label: 'Draft follow-up messages',
      description: 'Prepare apology and follow-up drafts for missed calls from known contacts.',
      config: {
        agentId: SANDBOX_AGENT_ID,
        promptTemplate: [
          'You are Allen’s assistant operating in a sandbox to draft texts.',
          'The workflow result `phoneCalls` contains an array of phone calls. Each entry includes fields such as:',
          '- `status` (missed, answered, voicemail, unknown)',
          '- `direction` (incoming or outgoing)',
          '- `address` (phone number)',
          '- `displayName` when available from contacts',
          '- `timestamp` for when the call occurred',
          '',
          'Instructions:',
          '1. Focus on calls where `status` is `missed` and `contactName` is present.',
          '2. For each, draft a short text message that:',
          '   - Starts with an apology for missing the call.',
          '   - Asks what the caller needs or suggests a quick way to help.',
          '   - Offers an option to schedule a follow-up if appropriate.',
          '3. If a missed call does not have a matching contact, note it separately and recommend a next step.',
          '4. Ignore answered or outgoing calls except for a brief summary.',
          '',
          'Produce the output as a tidy checklist with the contact name, when they called, and the draft text. Do not send anything automatically;',
          'these are drafts for Allen to review.',
        ].join('\n'),
        inputVariables: [],
        handoffStrategy: 'append-to-chat',
      },
    },
  ];

  const edges: TaskSequenceEdge[] = [
    {
      from: 'list-phone-calls',
      to: 'draft-call-followups',
    },
  ];

  return {
    id: CALL_FOLLOWUP_WORKFLOW_ID,
    name: 'Draft follow-ups for missed calls',
    description:
      'Every hour gather phone calls and draft apology texts for missed calls from contacts.',
    categories: ['Phone', 'Personal'],
    status: 'paused',
    trigger: hourlyTrigger(),
    sequence: {
      nodes,
      edges,
    },
    createdAt: timestamp,
    updatedAt: timestamp,
    lastRunAt: undefined,
    nextRunAt: undefined,
  };
}

export function createDefaultWorkflows(timestamp: string = new Date().toISOString()): Task[] {
  return [buildTextReplyWorkflow(timestamp), buildPhoneCallFollowupWorkflow(timestamp)];
}

export const DEFAULT_WORKFLOW_IDS = {
  TEXT_REPLY: TEXT_REPLY_WORKFLOW_ID,
  CALL_FOLLOWUP: CALL_FOLLOWUP_WORKFLOW_ID,
} as const;
