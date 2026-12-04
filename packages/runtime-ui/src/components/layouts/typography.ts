export const uiText = {
  caption: 'text-xs',
  control: 'text-[0.8125rem] leading-[1.125rem]',
  body: 'text-sm',
  heading: 'text-base',
  title: 'text-lg',
} as const;

// Typography utility classes for consistent styling across all tab components

export const typography = {
  // Tab content container
  container: 'p-6',

  // Section spacing
  section: 'space-y-6',

  // Main section headers (with icons)
  sectionHeader: `${uiText.title} font-semibold text-slate-100 mb-4 flex items-center gap-2`,

  // Subsection headers (without icons)
  subsectionHeader: `${uiText.heading} font-medium text-slate-100 mb-3`,

  // Field labels (left side of key-value pairs)
  fieldLabel: 'text-sm font-medium text-slate-400',

  // Field values (right side of key-value pairs)
  fieldValue: 'text-sm text-slate-100 mt-1',

  // Field value - emphasized (for important values)
  fieldValueEmphasized: 'text-sm font-medium text-slate-100 mt-1',

  // Grid container for field pairs
  fieldGrid: 'grid grid-cols-1 sm:grid-cols-2 gap-4',

  // Full-width field container
  fieldFull: 'col-span-1 sm:col-span-2',

  // Code/monospace text (for paths, commands, etc.)
  code: 'font-mono text-xs bg-slate-900 text-slate-200 p-2 rounded border border-slate-700',

  // Inline code
  codeInline: 'font-mono text-xs px-1 py-0.5 bg-slate-800 text-slate-200 rounded',

  // Status indicators
  status: {
    success: 'text-green-400',
    warning: 'text-yellow-400',
    error: 'text-red-400',
    info: 'text-blue-400',
    neutral: 'text-slate-400',
  },

  // Body text
  body: `${uiText.body} text-slate-300`,

  // Small text (descriptions, help text)
  small: `${uiText.caption} text-slate-400`,

  // Large values (for metrics, counts)
  largeValue: 'text-2xl font-semibold text-slate-100',

  // Medium values
  mediumValue: 'text-lg font-medium text-slate-100',

  // Card containers
  card: 'bg-slate-900/70 p-4 rounded-lg',
  cardBordered: 'bg-slate-900/70 p-4 rounded-lg border border-slate-700/60',

  // Info boxes
  infoBox: {
    blue: 'bg-blue-900/20 border border-blue-700/50 rounded-lg p-4',
    green: 'bg-green-900/20 border border-green-700/50 rounded-lg p-3',
    red: 'bg-red-900/20 border border-red-700/50 rounded-lg p-3',
    yellow: 'bg-yellow-900/20 border border-yellow-700/50 rounded-lg p-3',
    amber: 'bg-amber-900/20 border border-amber-700/50 rounded-lg p-4',
    neutral: 'bg-slate-900/50 border border-slate-700/50 rounded-lg p-4',
  },

  // Info box text
  infoText: {
    blue: 'text-sm text-blue-300',
    green: 'text-sm text-green-300',
    red: 'text-sm text-red-300',
    yellow: 'text-sm text-yellow-300',
    amber: 'text-sm text-amber-300',
    neutral: 'text-sm text-slate-300',
  },

  // Empty states
  emptyState: {
    container: 'text-center py-12',
    icon: 'w-12 h-12 text-slate-500 mx-auto mb-4',
    title: 'text-lg font-medium text-slate-100 mb-2',
    description: 'text-slate-400 max-w-md mx-auto',
  },

  // Tag/badge containers
  tagContainer: 'flex flex-wrap gap-2',

  // Tags/badges
  tag: {
    blue: 'px-3 py-1 rounded-full text-xs font-medium bg-blue-900/40 text-blue-200',
    green: 'px-3 py-1 rounded-full text-xs font-medium bg-green-900/40 text-green-200',
    red: 'px-3 py-1 rounded-full text-xs font-medium bg-red-900/40 text-red-200',
    yellow: 'px-3 py-1 rounded-full text-xs font-medium bg-yellow-900/40 text-yellow-200',
    purple: 'px-3 py-1 rounded-full text-xs font-medium bg-purple-900/40 text-purple-200',
    gray: 'px-3 py-1 rounded-full text-xs font-medium bg-slate-800 text-slate-200',
  },

  // Command/code tags
  codeTag: {
    green: 'text-xs bg-green-900/40 text-green-200 px-2 py-1 rounded font-mono',
    red: 'text-xs bg-red-900/40 text-red-200 px-2 py-1 rounded font-mono',
    blue: 'text-xs bg-blue-900/40 text-blue-200 px-2 py-1 rounded font-mono',
  },

  // Form inputs - dark theme
  input:
    'w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:ring-1 focus:ring-sky-500 focus:outline-none transition-colors',

  // Textarea - dark theme
  textarea:
    'w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 placeholder-slate-500 focus:border-sky-500 focus:ring-1 focus:ring-sky-500 focus:outline-none transition-colors resize-none',

  // Select - dark theme
  select:
    'w-full px-3 py-2 bg-slate-900 border border-slate-700 rounded-lg text-slate-100 focus:border-sky-500 focus:ring-1 focus:ring-sky-500 focus:outline-none transition-colors appearance-none cursor-pointer',

  // Button variants
  button: {
    primary:
      'px-4 py-2 bg-sky-600 text-white rounded-lg font-medium hover:bg-sky-700 focus:ring-2 focus:ring-sky-500 focus:ring-offset-2 focus:ring-offset-slate-900 transition-colors',
    secondary:
      'px-4 py-2 bg-slate-800 text-slate-200 border border-slate-700 rounded-lg font-medium hover:bg-slate-700 hover:border-slate-600 focus:ring-2 focus:ring-slate-500 focus:ring-offset-2 focus:ring-offset-slate-900 transition-colors',
    danger:
      'px-4 py-2 bg-red-600 text-white rounded-lg font-medium hover:bg-red-700 focus:ring-2 focus:ring-red-500 focus:ring-offset-2 focus:ring-offset-slate-900 transition-colors',
    ghost:
      'px-4 py-2 text-slate-400 rounded-lg font-medium hover:text-slate-200 hover:bg-slate-800 transition-colors',
  },

  // Toggle switch
  toggle: {
    track: 'relative inline-flex h-6 w-11 items-center rounded-full transition-colors',
    trackEnabled: 'bg-sky-500',
    trackDisabled: 'bg-slate-700',
    thumb: 'inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform',
    thumbEnabled: 'translate-x-5',
    thumbDisabled: 'translate-x-1',
  },
} as const;

// Helper function to combine classes
export function cn(...classes: (string | undefined | false)[]): string {
  return classes.filter(Boolean).join(' ');
}
