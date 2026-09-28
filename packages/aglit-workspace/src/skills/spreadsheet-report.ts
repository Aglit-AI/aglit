export const SPREADSHEET_REPORT_SKILL = {
  id: 'aglit_spreadsheet_report',
  name: 'Presentation-ready spreadsheet reports',
  description:
    'Build readable Google Sheets with clean tables, useful formulas, and visible image evidence when the task calls for screenshots.',
  kind: 'general',
  tags: ['google-sheets', 'spreadsheet', 'report', 'evidence', 'formatting'],
  content: [
    'Use this skill when a spreadsheet is a deliverable that another person will read or review.',
    'Plan reader-facing columns around the question being answered. Keep internal paths, raw asset URIs, ZIP extraction instructions, API fields, and duplicate links out of the visible report. Retain technical references in a separate audit tab only when needed.',
    'Write the values, then format the actual Sheet: title or overview, bold contrasting headers, frozen headers, comfortable widths and row heights, wrapped long text, consistent alignment, a filter for longer tables, and restrained status colors or borders.',
    'Add a small summary with formulas tied to the source rows when counts, rates, totals, or other derived values help review. Avoid static numbers that become stale after an edit.',
    'When screenshots are requested as evidence, place each actual image next to its result in a cell or clearly anchored image area, sized for inspection. Verify that the images render in the signed-in Google Sheets UI. A path, ZIP, or thumbnail gallery is not a substitute.',
    'Keep evidence private. Do not change Drive permissions or create anyone-readable links merely to make an IMAGE formula work. If the available API needs public image URLs, use authenticated UI insertion or report the concrete limitation.',
    'Before delivery, inspect the finished Sheet visually and read back the values and formulas. Share it privately with the authenticated requester email from your own Task requestedByEmail or trusted session login, even when the Sheet was created in a different Google account. Check requesterSharing.status on a newly created Sheet; if it says needs_attention, resolve the Google permission using custom_web_google_sheets share_sheet. Check existing Sheets too. Verify the requester has access, then include the Sheet URL and an inspected full-resolution preview in the completion message.',
  ].join('\n\n'),
  actions: [
    {
      id: 'build_report',
      name: 'build_report',
      description: 'Create and format a reader-facing Google Sheet',
      content:
        'Write the table, remove internal-only columns from the visible report, format the grid, add useful formula summaries, and verify the rendered Sheet.',
      tags: ['table', 'formatting', 'formulas'],
    },
    {
      id: 'attach_evidence',
      name: 'attach_evidence',
      description: 'Place private screenshot evidence beside results',
      content:
        'Use the original screenshots, insert them into the relevant result rows without broadening access, size them for inspection, and visually verify each inserted image.',
      tags: ['images', 'proof', 'privacy'],
    },
  ],
} as const;
