export const MERIDIAN_SKILLS = [
  {
    id: 'seed_custom_web_meridian',
    name: 'Meridian AI',
    description: 'Direct UI runbook for Meridian AI open, login, and download flows.',
    kind: 'website',
    website: 'meridian.ai',
    tags: ['meridian', 'ai', 'login', 'download'],
    content: [
      'Use this skill for Meridian AI when the work should be done through direct browser steps instead of the custom web wrapper.',
      'Reuse the current Meridian tab when possible. Stay in one workspace and avoid repeated reopen cycles.',
      'For login, use provided credentials only when they are explicitly available. If MFA, captcha, or a manual account step appears, stop and report that user action is required.',
      'For downloads, trigger the visible export or download control from the current Meridian context and verify that the browser download actually starts.',
    ].join('\n\n'),
    actions: [
      {
        id: 'action_open',
        name: 'open',
        description: 'Open Meridian AI',
        content: [
          'Navigate to `https://meridian.ai` or reuse the current Meridian tab.',
          'If Meridian opens directly into a signed-in workspace, keep that page.',
          'If Meridian lands on a login or marketing page, report the visible state clearly.',
        ].join('\n'),
        tags: ['meridian', 'open', 'navigation'],
      },
      {
        id: 'action_login',
        name: 'login',
        description: 'Run the Meridian AI login flow',
        content: [
          'Open the Meridian login surface and locate the email and password fields.',
          'Use the provided credentials only if they were explicitly supplied.',
          'Submit once, then confirm whether the page transitioned into an authenticated workspace.',
          'If login still requires MFA, captcha, or another manual step, stop and report that instead of guessing.',
        ].join('\n'),
        tags: ['meridian', 'login', 'auth'],
      },
      {
        id: 'action_download',
        name: 'download',
        description: 'Trigger a Meridian AI download from the current page',
        content: [
          'Stay in the current Meridian workspace or result page and locate the primary visible download or export control.',
          'Click the download control once and verify that the browser download begins.',
          'If the page exposes multiple export formats, prefer the primary or default format unless the user specified otherwise.',
        ].join('\n'),
        tags: ['meridian', 'download', 'export'],
      },
    ],
    agentIds: ['root-agent'],
  },
] as const;
