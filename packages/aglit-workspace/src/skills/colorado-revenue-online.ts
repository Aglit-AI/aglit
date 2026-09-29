/** Colorado portal behavior observed in the demo tax-ID workflow. */
export const COLORADO_REVENUE_ONLINE_SKILL = {
  id: 'demo_colorado_revenue_online',
  name: 'Colorado Revenue Online license lookup',
  description:
    'Check Colorado CAN and sales-tax locations; recover the portal security warning about duplicate tabs.',
  kind: 'website',
  website: 'https://www.colorado.gov/revenueonline/_/',
  tags: ['colorado', 'CO', 'revenue-online', 'CAN', 'sales-tax', 'license'],
  content: [
    'Assign one worker to Colorado. Revenue Online can reject duplicated or reopened browser tabs. Keep one live Colorado tab in the authenticated Chrome profile and use its returned tabId for every action and ID. Do not start a second Colorado attempt while another worker is using the site.',
    'If the page says “It appears you have duplicated a browser tab or window,” stop overlapping task attempts. Inspect the open tabs in that profile, close only stale Colorado tabs owned by this task, and start one fresh owned tab. Follow the visible restart or logoff control and retry one lookup once. Preserve unrelated user and agent tabs. If the same warning persists after this recovery, capture it as a blocker.',
    'A CAN can show several locations. Select and capture the requested location; a business-level listing alone does not prove that location’s status. Preserve exact NOT FOUND wording without inferring why the ID is absent. Record the original ID, submitted value, visible result, and screenshot for each lookup.',
  ].join('\n\n'),
  actions: [
    {
      id: 'verify_location',
      name: 'Verify location',
      description: 'Check a Colorado CAN and the requested location',
      content:
        'Use one retained tab, inspect the location-specific result, and capture the exact response and screenshot.',
      tags: ['CAN', 'location', 'evidence'],
    },
    {
      id: 'recover_duplicate_tab',
      name: 'Recover duplicate tab',
      description: 'Recover a Colorado duplicate-tab warning without touching unrelated tabs',
      content:
        'Stop overlapping workers, close stale task-owned Colorado tabs, reopen one tab, and retry once before reporting a blocker.',
      tags: ['duplicate', 'tab', 'recovery'],
    },
  ],
} as const;
