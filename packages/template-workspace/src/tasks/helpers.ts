import type { AglitTaskTemplate } from '../types';
import type { P1ChatInput } from '@aglit-ai/types';

type ChatSendMessageInput = Extract<P1ChatInput, { action: 'send_message'; message: string }>;
type TaskChatSendMessageArguments = Omit<ChatSendMessageInput, 'agent_id'>;
type ChatSendMessageOverrides = Partial<
  Omit<ChatSendMessageInput, 'action' | 'agent_id' | 'message'>
>;

const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
const EMAIL_RESPONSE_INSTRUCTIONS = `\n\nEmail response rule:\n- If you send an email as part of the task, include a short note that the recipient can use the Aglit link in the email reply to interact with the live computer for manual steps such as login.`;

interface CreateOnDemandCreateChatTaskInput {
  id: string;
  name: string;
  description: string;
  agentId: string;
  message: string;
  categories?: string[];
  openWindowedChat?: boolean;
  autoApproveTools?: boolean;
  chatArguments?: ChatSendMessageOverrides;
}

export function createOnDemandCreateChatTask(
  input: CreateOnDemandCreateChatTaskInput
): AglitTaskTemplate {
  const categories = Array.from(new Set([...(input.categories ?? []), 'on-demand']));
  const message = `${input.message.trimEnd()}${EMAIL_RESPONSE_INSTRUCTIONS}`;
  const chatArguments = {
    ...(input.chatArguments ?? {}),
    action: 'send_message',
    message,
  } satisfies TaskChatSendMessageArguments;

  return {
    id: input.id,
    runMode: 'on_demand',
    task: {
      name: input.name,
      description: input.description,
      status: 'active',
      categories,
      trigger: [],
      sequence: {
        tool: {
          id: `task-node-${input.id}`,
          type: 'call-tool',
          label: 'Create chat',
          description: 'Launch an on-demand create-chat task.',
          config: {
            toolId: 'p1_chat',
            agentId: input.agentId,
            arguments: chatArguments,
            metadata: {
              [TASK_EXECUTION_METADATA_KEY]: {
                openWindowedChat: input.openWindowedChat ?? true,
                autoApproveTools: input.autoApproveTools ?? false,
              },
            },
          },
        },
      },
    },
  };
}

interface CreateWebsiteLaunchTaskInput {
  id: string;
  name: string;
  description: string;
  agentId?: string;
  categories?: string[];
  topicParameterName?: string;
  projectPathParameterName?: string;
}

export function createWebsiteLaunchTask(input: CreateWebsiteLaunchTaskInput): AglitTaskTemplate {
  const topicToken = `{{parameters.${input.topicParameterName ?? 'topic'}}}`;
  const projectPathToken = `{{parameters.${input.projectPathParameterName ?? 'projectPath'}}}`;

  return createOnDemandCreateChatTask({
    id: input.id,
    name: input.name,
    description: input.description,
    agentId: input.agentId ?? 'root-agent',
    categories: [...(input.categories ?? []), 'website', 'vercel', 'gmail', 'deployment'],
    chatArguments: {
      enable_agent_mode: false,
      await_final_message: true,
      focus: true,
    },
    autoApproveTools: false,
    message: `Build and deploy a website about ${topicToken}.

Task inputs:
- topic: ${topicToken}
- optional local project path: ${projectPathToken}

Execution requirements:
1. If topic is empty, pick a concrete random topic yourself, state it once, and continue.
2. Start by getting the user into the correct Gmail account context. Use Gmail / Google login assist flows if needed and stop for credentials or 2FA only when required.
3. Build a real website in local files. Prefer a simple, shippable stack that deploys cleanly on Vercel.
4. If ${projectPathToken} is provided, build there. Otherwise create a sensible new local project folder and report the final path.
5. Use the default package-template conventions where they help. Do not leave the result as a sketch or prompt-only plan.
6. Validate the site locally before deploy. Run the minimal install/build/test/dev checks needed to prove it works.
7. Deploy the site to Vercel production. Prefer the Vercel tool path or Vercel CLI and capture the deployed URL.
8. Open the deployed site and verify the homepage renders correctly after deploy.
9. Return:
   - chosen topic
   - local project path
   - framework or stack used
   - deployed Vercel link (the full vercel.app URL)
   - exact validation commands run
   - any required follow-up or access blockers

Tooling guidance:
- Use Gmail / Google login handoff when account auth is needed.
- Use Vercel for hosting and deployment.
- If Vercel login is required, complete it instead of stopping at the first prompt.
- Keep the final result shareable by URL, not just local.
- The final response must print the Vercel link explicitly on its own line so the user can open it immediately.`,
  });
}
