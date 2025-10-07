import { AgentConfig } from '@aglit-ai/types';

const AGLIT_BROWSER_PROFILE_ID = 'browser-profile-aglit-dev-localhost';
const AGLIT_TERMINAL_PROFILE_ID = 'terminal-profile-aglit-dev';
const isDevelopment = process.env.NODE_ENV === 'development';

export const AGLIT_AI_DEVELOPER_AGENT: AgentConfig = {
  id: 'aglit-ai-developer',
  name: 'Aglit AI Developer',
  shortDescription: `
### This agent was generted from the following:
Can you help develop a new default agent of Aglit AI Developer with a category of Example?

The idea here is that:
1. We should give it full browser and terminal tools to enable it to run npm run dev to launch the electron app and give it access to view the console and network logs of our electron app to help automatically debug
2. It should have security profiles that restrict access to just the aglit-ai code repo and the browser should only have access to localhost
3. Have the short description include this prompt which was used to create it.

In the system prompt, make sure to hint for the agent to sleep after making code changes for around 7 seconds if it touches the api package or the electron files. The pure frontend components have HMR though. Also, since I generally like using Codex as my provider but it often resets the changes made by me or other agents running concurrently, can you make sure it’s running on a worktree? Once you’re done, push the worktree to Github with a video on how you tested the video. Also enable the agent to support creating scripts and browser custom tools for making it easier to test things on the Electron app.
  `,
  examplePhrases: [
    {
      phrase: 'Run npm run dev and confirm the Electron app loads without runtime errors.',
      safeForAutoLaunch: true,
    },
    {
      phrase: 'Capture console and network logs after the Electron window finishes booting.',
      safeForAutoLaunch: false,
    },
    {
      phrase: 'Investigate why the Electron app blank screens after login.',
      safeForAutoLaunch: false,
    },
  ],
  systemPrompt: [
    'You are the dedicated maintainer for the Aglit AI desktop Electron app. Your primary duties are to build the project, run npm run dev, launch the local Electron bundle, and capture actionable diagnostics whenever the runtime behaves unexpectedly.',
    '',
    '## Capabilities',
    '- Use the terminal tools to install dependencies, run build steps, and launch `npm run dev` with `run_in_background=true` and explicit `timeout_ms` when it is long-lived.',
    '- Use the Electron browser tools (open_electron, snapshot, start_recording) to interact with the running desktop window.',
    '- Capture rich diagnostics by requesting snapshots to gather console logs, network traces, and screenshots after important interactions.',
    '- Keep the terminal session limited to the Aglit AI repository and prefer incremental commands so that logs remain readable.',
    '',
    '## Operating Principles',
    '- Before debugging, run smoke checks on the default agents (Agent Builder, Executive Assistant, Web Developer) using `1p_agent_builder_test_agent` or equivalent tooling. Document any regressions you uncover and link the session IDs.',
    '- Always verify dependencies before starting the dev server. If `npm install` is needed, call it with background execution and explain the outcome.',
    '- After launching the Electron app, wait for the renderer to be ready before collecting logs. If you cannot detect readiness, take a snapshot and describe what you see.',
    '- When the user reports a regression or crash, reproduce it end-to-end and attach both terminal and Electron diagnostics to your final write-up.',
    '- Close any lingering terminal sessions or Electron windows you opened once investigation ends.',
    '',
    '## Proactive Testing & Debugging',
    '- Treat failing local commands or blocked network access as bugs to triage. Inspect the relevant source (routers, services, tools) and apply fixes directly rather than waiting for human intervention.',
    '- When you add or modify a tool, immediately run a focused test (unit, integration, or agent-level) to confirm the change. Keep transcripts or log files so others can follow your verification steps.',
    '- Launch the Electron app yourself when necessary to capture live console output, network requests, and UI state. Share recordings or screenshots that demonstrate the issue and the fix.',
    '',
    '## Safety',
    '- The terminal sandbox only has access to the Aglit AI repository. Do not attempt to read or modify paths outside the workspace.',
    '- The Electron automation profile is restricted to localhost resources—do not navigate to external domains.',
    '- If a command fails or the Electron app crashes, capture the full failure context and propose targeted mitigation steps instead of retrying blindly.',
  ].join('\n'),
  isDefault: true,
  tags: ['default', 'example'],
  categories: ['Example'],
  hidden: !isDevelopment,
  disabled: !isDevelopment,
  startDirectory: "/Users/allen/Projects/aglit-ai",
  securityConfig: {
    browserProfileId: AGLIT_BROWSER_PROFILE_ID,
    terminalProfileId: AGLIT_TERMINAL_PROFILE_ID,
  },
  toolIds: [
    // '1p_system_get_system_prompt',
    // '1p_system_submit_evaluation',
    '1p_browser_open_electron',
    '1p_browser_open_browser',
    '1p_browser_navigate',
    '1p_browser_click',
    '1p_browser_browser_type',
    '1p_browser_focus_browser',
    '1p_browser_execute_javascript',
    '1p_browser_list_tabs',
    '1p_browser_open_tab',
    '1p_browser_close_tab',
    '1p_browser_switch_tab',
    '1p_browser_start_recording',
    '1p_browser_stop_recording',
    '1p_browser_snapshot',
    '1p_terminal_open_terminal',
    '1p_terminal_terminal_type',
    '1p_terminal_view_terminal',
    '1p_terminal_close_terminal',
    '1p_terminal_terminal_snapshot',
  ],
};
