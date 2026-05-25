import type { AglitTaskTemplate } from '@aglit-ai/template-workspace';

const ROOT_AGENT_ID = 'root-agent';
const TASK_EXECUTION_METADATA_KEY = 'taskExecution';
export const AGLIT_MANAGED_DEVICE_CANARY_PRD_TASK_ID = 'aglit-managed-device-canary-qa-on-demand';
export const AGLIT_MANAGED_DEVICE_CANARY_PRD_PLACEHOLDER =
  '__AGLIT_MANAGED_DEVICE_CANARY_PRD__';

function createAglitChatTask(input: {
  id: string;
  name: string;
  description: string;
  categories: string[];
  message: string;
}): AglitTaskTemplate {
  return {
    id: input.id,
    runMode: 'on_demand',
    task: {
      name: input.name,
      description: input.description,
      status: 'active',
      categories: ['aglit', 'on-demand', ...input.categories],
      trigger: [],
      sequence: {
        tool: {
          id: `task-node-${input.id}`,
          type: 'call-tool',
          label: 'Create chat',
          description: `Launch ${input.name}.`,
          config: {
            toolId: 'p1_chat',
            agentId: ROOT_AGENT_ID,
            arguments: {
              action: 'send_message',
              enable_agent_mode: false,
              await_final_message: true,
              focus: true,
              message: input.message,
            },
            metadata: {
              [TASK_EXECUTION_METADATA_KEY]: {
                openWindowedChat: true,
                autoApproveTools: false,
              },
            },
          },
        },
      },
    },
  };
}

export const AGLIT_TASKS: AglitTaskTemplate[] = [
  createAglitChatTask({
    id: AGLIT_MANAGED_DEVICE_CANARY_PRD_TASK_ID,
    name: 'Managed Device Canary QA',
    description:
      'Run the production managed-device canary from the PRD.md source-of-truth checklist.',
    categories: ['canary', 'qa', 'managed-device', 'release'],
    message: AGLIT_MANAGED_DEVICE_CANARY_PRD_PLACEHOLDER,
  }),
  createAglitChatTask({
    id: 'aglit-smoke-test-on-demand',
    name: 'Smoke Test',
    description:
      'Verify that desktop, browser, and terminal tools are available, reliable, and wired into the current computer session.',
    categories: ['smoke-test', 'qa', 'tools'],
    message: `Run an Aglit local smoke test for the current computer session.

Goal:
- Ensure desktop, browser, and terminal tools actually work reliably and are hooked up.

Requirements:
1. Desktop: use p1_desktop for a non-destructive check such as listing apps or inspecting the active desktop/app state.
2. Browser: use p1_browser for a non-destructive check such as opening or inspecting a simple page in a background/safe tab.
3. Terminal: use p1_terminal for a non-destructive shell check such as printing the working directory, Node version, and a short echo.
4. Verify each tool returns structured evidence, not just a launched request.
5. Retry a failed check once with a short wait, then continue to the remaining checks.
6. Do not make durable changes to the machine.

Return:
1. A concise pass/fail table with rows for desktop, browser, and terminal.
2. The exact evidence for each row: command/action used, observed output or state, and any retry.
3. A final overall status: pass, partial, or fail.
4. Any wiring issue that would block task launch, live streams, or future automation.`,
  }),
  createAglitChatTask({
    id: 'aglit-computer-setup-on-demand',
    name: 'Computer Setup',
    description:
      'Prepare a managed computer by installing required Aglit, Codex, Claude, and browser extension software when missing.',
    categories: ['computer-setup', 'managed-device', 'installation'],
    message: `Set up this computer for Aglit managed-device use.

Goal:
- Ensure a real managed browser runtime, required browser extensions, and desktop apps are installed, without reinstalling anything that is already present.

Install or verify:
1. Real Chrome/Chromium browser runtime used by OAuth and browser tools.
2. Chrome extension: Aglit AI.
3. Chrome extension: Codex.
4. Chrome extension: Claude.
5. Desktop app: Aglit AI.
6. Desktop app: Codex App.
7. Desktop app: Claude App.

Execution requirements:
1. First inspect the current machine state with desktop, browser, and terminal tools.
2. For each item, determine whether it is already installed and usable.
3. Install only missing items.
4. Prefer official/stable install paths already used by this repo or the local managed-device runtime.
5. The browser runtime must be real installed Google Chrome or Chromium. Do not use Playwright-managed Chromium, bundled test browsers, or Linux snap placeholder launchers such as an uninstalled chromium-browser wrapper.
6. Report the browser executable path, resolved realpath when available, version output, and browser profile path used for OAuth and browser tools.
7. Do not remove existing apps, profiles, extensions, or user data.
8. If an installer requires user credentials, MFA, or manual approval, stop at that step and report exactly what is needed.
9. After installation or verification, run a quick launch/availability check for each app and extension.

Return:
1. A table with each item, status (already-installed, installed, blocked, failed), and evidence.
2. Browser runtime evidence proving the selected browser is not Playwright-managed Chromium or a bundled test browser.
3. Any manual follow-up needed.
4. A final setup readiness status for Aglit managed-device workflows.`,
  }),
  createAglitChatTask({
    id: 'aglit-account-login-on-demand',
    name: 'Account Login',
    description:
      'Login managed-device accounts using configured p1_passwords credentials, starting with allen@aglit.ai.',
    categories: ['account-login', 'managed-device', 'credentials'],
    message: `Login managed-device accounts for this computer.

Credential source:
- Use p1_passwords to retrieve configured credentials for each expected login site.
- Do not search the repository or package secret tree directly for account passwords.
- Do not ask the user for the password when p1_passwords can return it.
- Submit the returned password only into the matching visible login page for the requested site/account.
- Do not print, log, copy, or summarize raw passwords, cookies, tokens, or credential payloads.

Account for now:
- allen@aglit.ai

Login targets:
1. Google
2. GitHub
3. Vercel

Execution requirements:
1. Resolve the current managed device id from local managed-device/runtime context when possible.
2. For each login target, call p1_passwords with the target website and username allen@aglit.ai.
3. If p1_passwords returns credential_not_configured, report that configured credentials are missing and stop without inventing credentials.
4. Use browser-visible login flows for Google, GitHub, and Vercel.
5. Submit the p1_passwords password only into the intended login page for allen@aglit.ai.
6. If MFA, CAPTCHA, passkey, or external approval is required, stop and report the exact blocker.
7. Confirm login by inspecting account identity or a signed-in page for each service.
8. For Google, also generate the desktop Google OAuth consent URL from the local runtime using /oauth/google/auth-url, open it in the same browser profile, approve the full workspace scopes for allen@aglit.ai, and verify the desktop OAuth store has Gmail/Docs/Sheets/Drive permissions.
9. Required Google OAuth scopes include openid, userinfo.profile, userinfo.email, drive, drive.file, documents, spreadsheets, presentations, gmail.modify, and gmail.send.
10. For mailbox-only debugging, use /oauth/google/auth-url with gmail.modify and gmail.send scopes and verify /oauth/google/mailbox-status for allen@aglit.ai.

Return:
1. A table for Google, GitHub, and Vercel with status: logged-in, already-logged-in, blocked-mfa, blocked-captcha, missing-credentials, failed.
2. Google OAuth readiness for Gmail, Docs, Sheets, and Drive, including missing scopes if any.
3. Any required manual follow-up.`,
  }),
  createAglitChatTask({
    id: 'aglit-integrations-sanity-on-demand',
    name: 'Integrations Sanity',
    description:
      'Verify task launch and core integrations by exercising GitHub, Vercel, Google Docs, Gmail, and Google Sheets with rich artifacts.',
    categories: ['integrations', 'canary', 'qa'],
    message: `Run the Aglit managed-device integrations sanity check.

Goal:
- Verify that tasks and integrations work end-to-end after Computer Setup and Account Login have passed.
- This is the managed-device canary smoke test for integration readiness.

Prerequisites:
1. Computer Setup task has already verified required apps and extensions.
2. Account Login task has already signed in allen@aglit.ai where required.
3. If a prerequisite is not true, stop and report which prerequisite failed.

Required integration checks:
1. GitHub: create a small PR against an appropriate low-risk test/sandbox repo or branch. The PR must include a unique canary marker, a short body, and evidence that it was submitted. Do not modify production code unless the repo explicitly has a canary/sandbox path.
2. Vercel: start or deploy a tiny canary app/project using the signed-in account. Verify the deployment page or app URL loads. Prefer a disposable canary project/app if available.
3. Google Docs: create a polished Google Doc with a title, heading hierarchy, a table, bullets, bold/italic formatting, and at least one embedded or attached image. Include the unique canary marker in the document. Return an inline screenshot of the opened Google Doc showing the canary marker and rich content.
4. Gmail: send an email from allen@aglit.ai to allen@aglit.ai with the unique canary marker, a formatted body, and at least one attachment or image. Do not send to external recipients. Return an inline screenshot of the sent email showing the canary marker and attachment/image evidence.
5. Primary assistant email: send email canary prompts to the primary assistant mailbox aliases for Meridian/Merdy, Handshake/Handy, Scale AI/Scally, Capital One/Cappy, OpenAI/Opy, and xAI/Xari. Each email must include the unique canary marker and must verify that a response email arrives for that assistant. Prefer the Gmail API when authenticated; if Gmail API token refresh is unavailable, use visible CUA/browser Gmail from allen@aglit.ai to send the canary email and inspect the reply thread. At least one response must include a rendered inline image or image attachment proof, and at least one approval-required prompt must verify the assistant pauses on a tool approval instead of auto-running the risky action.
6. Google Sheets: create a spreadsheet with multiple tabs or sections, formulas, formatting, a chart or table-style summary, and an image/attachment reference where supported. Include the unique canary marker. Return an inline screenshot of the opened spreadsheet showing the canary marker and formula/chart or summary evidence.

Artifact requirements:
1. Use a unique canary marker: aglit-canary-{{workflow.runId}}.
2. Attach or generate at least one small test image for the Docs/Gmail/Sheets checks.
3. Use real integrations and visible proof surfaces; do not treat a draft-only or local-only file as a pass.
4. The primary assistant email row must include sent email IDs or visible CUA/browser Gmail sent-state proof, reply email IDs or thread IDs, task/chat session IDs when available, and inline screenshots proving a response email arrived.
5. The Google Doc, Gmail sent email, primary assistant email response, and Google Sheet rows must include inline screenshots, not only URLs, IDs, or text notes.
6. Keep all created assets clearly named as canary/test artifacts.
7. Do not expose raw secrets, cookies, tokens, or passwords in outputs.

Return:
1. A pass/fail table for task launch, GitHub PR, Vercel app, Google Doc, Gmail email, primary assistant email, and Google Sheet.
2. Links or stable identifiers for every created artifact.
3. Inline screenshots for the opened Google Doc, sent Gmail, primary assistant email response, approval card, and opened Google Sheet.
4. A short proof note for each integration.
5. Cleanup recommendations for any disposable canary artifacts.
6. Final overall canary status: pass, partial, or fail.`,
  }),
];
