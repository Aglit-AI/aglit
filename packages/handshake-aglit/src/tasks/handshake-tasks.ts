import type { AglitTaskTemplate } from '@aglit-ai/template-aglit';
import { createOnDemandCreateChatTask } from '@aglit-ai/template-aglit';
import { HANDSHAKE_LUCAS_AGENT_ID } from '../agents/index.js';

export const HANDSHAKE_TASKS: AglitTaskTemplate[] = [
  createOnDemandCreateChatTask({
    id: 'handshake-rl-environment-prd-on-demand',
    name: 'Create RL Environment PRD',
    description:
      'Explore a target website and produce an RL-environment PRD grounded in the actual workflow.',
    agentId: HANDSHAKE_LUCAS_AGENT_ID,
    categories: ['joinhandshake', 'rl', 'prd', 'website'],
    autoApproveTools: true,
    message: `Create an RL-environment PRD for the target website or workflow.

Interpret requests like "Create an RL copy of X", "Create an RL clone of X", or "Create an RL environment that mimics X" as requests to define a production-ready RL environment modeled on that real product flow.

Execution requirements:
1. Use browser tools to explore the real website or product flow before writing the PRD.
2. Map the concrete pages, user states, edge cases, and success/failure paths that matter for the environment.
3. Treat these delivery constraints as default requirements unless the user explicitly overrides them:
   - all environment APIs must be defined and managed in OpenAPI specs
   - every environment action must correspond to a restorable state transition, including database-backed state where needed
   - if the user does not provide an existing repo or codebase, create a new dedicated RL-environment project under ~/.aglit-ai/<project-slug> instead of trying to implement inside the current Aglit repo
   - greenfield RL-environment projects should be initialized as their own git repositories, prepared to publish to GitHub, and structured for independent deployment
   - the environment must have a documented local run path for developers
   - the final task set must include a way for the user to launch the environment locally
   - the delivered environment is expected to be fully implemented, backed by real databases/services as appropriate, deployed on Vercel, and returned as a working Vercel URL
   - final delivery must include QA verification proving the environment works end to end
4. Write the PRD in Google Docs and return the Google Docs link in the final response. Prefer using the Office tool to draft and format the PRD cleanly before uploading or transferring it into Google Docs. If browser typing is required, it is acceptable to paste the full PRD text in one operation instead of typing it line by line. The PRD should still be concise but implementation-ready.
5. The PRD must include:
   - product/workflow summary
   - environment goal
   - user persona and task objective
   - environment boundaries and exclusions
   - reset conditions and seeded starting states
   - state model and restore/replay strategy for every meaningful action
   - observation space
   - action space
   - reward model
   - termination conditions
   - API surface with an explicit OpenAPI ownership requirement
   - backend/data model requirements, including databases and seeded fixtures
   - local development and local launch requirements
   - hosting/deployment plan with Vercel as the default target
   - instrumentation/data requirements
   - evaluation scenarios
   - QA plan that proves the environment actually works after deployment
   - major risks and open questions
6. End with a recommended next step section that proposes creating a Linear epic and implementation tickets from the PRD, plus a dedicated local-launch task for the user.
7. If the target website is not provided, ask for it before proceeding.`,
  }),
  createOnDemandCreateChatTask({
    id: 'handshake-linear-rl-delivery-plan-on-demand',
    name: 'Create RL Delivery Plan in Linear',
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
4. Ensure the Linear plan includes explicit tickets for:
   - greenfield project bootstrap under ~/.aglit-ai/<project-slug> when no existing repo is supplied
   - git and GitHub repository setup for the RL environment project
   - OpenAPI spec design and API lifecycle ownership
   - restorable state architecture for every environment action
   - real database and seed-data setup
   - local development and local launch workflow
   - Vercel deployment and configuration
   - QA verification against the deployed environment
5. Include a ticket or task definition that lets the user launch the RL environment locally with explicit commands and prerequisites.
6. Every ticket set should make the final deliverable unambiguous: a working Vercel URL that reproduces the target workflow as an RL environment.
7. Recommend an execution order for agents taking the tickets.
8. If Linear access is available, create the tickets directly. If not, return copy-ready Linear ticket content in a structured list.`,
  }),
  createOnDemandCreateChatTask({
    id: 'handshake-implement-linear-ticket-on-demand',
    name: 'Implement RL Environment',
    description:
      'Take Linear tickets, implement them in code, and return proof that the features work.',
    agentId: HANDSHAKE_LUCAS_AGENT_ID,
    categories: ['joinhandshake', 'linear', 'implementation', 'proof'],
    autoApproveTools: true,
    message: `Implement the assigned Linear ticket or ticket set and prove the delivered behavior works.

Execution requirements:
1. Restate the selected Linear ticket IDs, scope, and acceptance criteria before editing code.
2. Create and use a dedicated git worktree for the implementation.
3. Preserve these default delivery constraints unless the user explicitly overrides them:
   - if the user did not provide an existing repo or codebase, bootstrap a new dedicated RL-environment project under ~/.aglit-ai/<project-slug> instead of exploring or modifying the Aglit product repo
   - greenfield RL-environment work should initialize its own git repository, be ready to publish to GitHub, and be treated as an independently deployable project
   - all APIs must be implemented from managed OpenAPI specs
   - every user/environment action must map to a state the system can restore, including databases and backing services
   - the environment must support local development and local launch with explicit commands
   - the user must have a dedicated task or launch path to run the environment locally
   - the environment must be deployed on Vercel with real databases/services as needed, not a purely local mock
   - the end result must include a usable Vercel link
   - QA verification must prove the RL environment actually works
4. Restate whether you are working in an existing repo or bootstrapping a new project. If no repo was supplied, create the new project first under ~/.aglit-ai/<project-slug>.
5. Implement the smallest complete change set needed for the tickets.
6. Add or update the local launch workflow so a user can run the environment locally with clear commands and prerequisites.
7. Publish or prepare the project as a standalone git/GitHub repo when the work is greenfield unless the user explicitly asked to keep it local-only.
8. Deploy the completed environment to Vercel and configure the required real databases/services.
9. Run targeted validation covering local launch, changed behavior, and deployed-environment QA.
10. Return explicit proof for each completed ticket, such as:
   - test results
   - screenshots
   - recordings
   - logs
   - OpenAPI artifacts
   - local launch commands and local run proof
   - project path and repo details for greenfield projects
   - deployed Vercel URL
   - step-by-step verification notes
11. If a ticket cannot be fully completed, state what remains blocked and what proof is still missing.`,
  }),
  createOnDemandCreateChatTask({
    id: 'handshake-launch-rl-environment-locally-on-demand',
    name: 'Launch RL Environment Locally',
    description:
      'Run the RL environment locally, verify it starts, and return the exact launch steps for the user.',
    agentId: HANDSHAKE_LUCAS_AGENT_ID,
    categories: ['joinhandshake', 'rl', 'local', 'launch'],
    autoApproveTools: true,
    message: `Launch the RL environment locally and verify the user can run it on their machine.

Execution requirements:
1. Restate the local launch target, expected entrypoint, and prerequisites before running anything.
2. Use the repo's documented local run path when available. If none exists, create the smallest correct local launch path and document it clearly.
3. Start the environment locally and verify that it actually boots and serves the expected app or API.
4. Return the exact commands, environment setup, and URLs/ports the user needs for local use.
5. Include explicit proof that the local environment works, such as startup logs, screenshots, health checks, or browser verification.
6. If local launch is blocked, state the blocker precisely and what must be fixed.`,
  }),
];
