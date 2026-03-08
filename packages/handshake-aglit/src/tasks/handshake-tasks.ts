import type { AglitTaskTemplate } from '@aglit-ai/template-aglit';
import { createOnDemandCreateChatTask } from '@aglit-ai/template-aglit';
import { HANDSHAKE_LUCAS_AGENT_ID } from '../agents/index.js';

export const HANDSHAKE_TASKS: AglitTaskTemplate[] = [
  createOnDemandCreateChatTask({
    id: 'handshake-rl-environment-prd-on-demand',
    name: 'Joinhandshake RL Environment PRD',
    description:
      'Explore a target website and produce an RL-environment PRD grounded in the actual workflow.',
    agentId: HANDSHAKE_LUCAS_AGENT_ID,
    categories: ['joinhandshake', 'rl', 'prd', 'website'],
    autoApproveTools: true,
    message: `Create an RL-environment PRD for the target website or workflow.

Execution requirements:
1. Use browser tools to explore the real website or product flow before writing the PRD.
2. Map the concrete pages, user states, edge cases, and success/failure paths that matter for the environment.
3. Produce a concise but implementation-ready PRD that includes:
   - product/workflow summary
   - environment goal
   - user persona and task objective
   - environment boundaries and exclusions
   - reset conditions and seeded starting states
   - observation space
   - action space
   - reward model
   - termination conditions
   - instrumentation/data requirements
   - evaluation scenarios
   - major risks and open questions
4. End with a recommended next step section that proposes creating a Linear epic and implementation tickets from the PRD.
5. If the target website is not provided, ask for it before proceeding.`,
  }),
  createOnDemandCreateChatTask({
    id: 'handshake-linear-rl-delivery-plan-on-demand',
    name: 'Joinhandshake RL Delivery Plan in Linear',
    description:
      'Turn an RL-environment PRD into a Linear epic and implementation tickets with proof requirements.',
    agentId: HANDSHAKE_LUCAS_AGENT_ID,
    categories: ['joinhandshake', 'rl', 'linear', 'planning'],
    autoApproveTools: true,
    message: `Take an approved RL-environment PRD and convert it into an execution plan in Linear.

Execution requirements:
1. Summarize the PRD scope in one paragraph before ticket creation.
2. Create or propose a Linear epic for the environment effort.
3. Break the work into implementation-ready Linear tickets with:
   - clear problem statement
   - concrete scope
   - dependencies
   - acceptance criteria
   - validation steps
   - required proof artifacts for completion
4. Recommend an execution order for agents taking the tickets.
5. If Linear access is available, create the tickets directly. If not, return copy-ready Linear ticket content in a structured list.`,
  }),
  createOnDemandCreateChatTask({
    id: 'handshake-implement-linear-ticket-on-demand',
    name: 'Joinhandshake Implement Linear Tickets',
    description:
      'Take Linear tickets, implement them in code, and return proof that the features work.',
    agentId: HANDSHAKE_LUCAS_AGENT_ID,
    categories: ['joinhandshake', 'linear', 'implementation', 'proof'],
    autoApproveTools: true,
    message: `Implement the assigned Linear ticket or ticket set and prove the delivered behavior works.

Execution requirements:
1. Restate the selected Linear ticket IDs, scope, and acceptance criteria before editing code.
2. Create and use a dedicated git worktree for the implementation.
3. Implement the smallest complete change set needed for the tickets.
4. Run targeted validation covering the changed behavior.
5. Return explicit proof for each completed ticket, such as:
   - test results
   - screenshots
   - recordings
   - logs
   - step-by-step verification notes
6. If a ticket cannot be fully completed, state what remains blocked and what proof is still missing.`,
  }),
];
