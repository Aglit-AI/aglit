// Typography utility classes for consistent styling across all tab components

export const typography = {
  // Tab content container
  container: 'p-6',

  // Section spacing
  section: 'space-y-6',

  // Main section headers (with icons)
  sectionHeader:
    'text-lg font-semibold text-neutral-900 dark:text-neutral-100 mb-4 flex items-center gap-2',

  // Subsection headers (without icons)
  subsectionHeader: 'text-base font-medium text-neutral-900 dark:text-neutral-100 mb-3',

  // Field labels (left side of key-value pairs)
  fieldLabel: 'text-sm font-medium text-neutral-600 dark:text-neutral-400',

  // Field values (right side of key-value pairs)
  fieldValue: 'text-sm text-neutral-900 dark:text-neutral-100 mt-1',

  // Field value - emphasized (for important values)
  fieldValueEmphasized: 'text-sm font-medium text-neutral-900 dark:text-neutral-100 mt-1',

  // Grid container for field pairs
  fieldGrid: 'grid grid-cols-1 sm:grid-cols-2 gap-4',

  // Full-width field container
  fieldFull: 'col-span-1 sm:col-span-2',

  // Code/monospace text (for paths, commands, etc.)
  code: 'font-mono text-xs bg-neutral-50 dark:bg-neutral-800 p-2 rounded border',

  // Inline code
  codeInline:
    'font-mono text-xs px-1 py-0.5 bg-neutral-100 dark:bg-neutral-700 text-neutral-700 dark:text-neutral-200 rounded',

  // Status indicators
  status: {
    success: 'text-green-600 dark:text-green-400',
    warning: 'text-yellow-600 dark:text-yellow-400',
    error: 'text-red-600 dark:text-red-400',
    info: 'text-blue-600 dark:text-blue-400',
    neutral: 'text-neutral-500 dark:text-neutral-400',
  },

  // Body text
  body: 'text-sm text-neutral-700 dark:text-neutral-300',

  // Small text (descriptions, help text)
  small: 'text-xs text-neutral-600 dark:text-neutral-400',

  // Large values (for metrics, counts)
  largeValue: 'text-2xl font-semibold text-neutral-900 dark:text-neutral-100',

  // Medium values
  mediumValue: 'text-lg font-medium text-neutral-900 dark:text-neutral-100',

  // Card containers
  card: 'bg-neutral-50 dark:bg-neutral-700/50 p-4 rounded-lg',
  cardBordered:
    'bg-white dark:bg-neutral-800 p-4 rounded-lg border border-neutral-200 dark:border-neutral-600',

  // Info boxes
  infoBox: {
    blue: 'bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg p-4',
    green:
      'bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg p-3',
    red: 'bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-3',
    yellow:
      'bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg p-3',
    amber:
      'bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-4',
    neutral:
      'bg-neutral-50 dark:bg-neutral-700/50 border border-neutral-200 dark:border-neutral-600 rounded-lg p-4',
  },

  // Info box text
  infoText: {
    blue: 'text-sm text-blue-800 dark:text-blue-300',
    green: 'text-sm text-green-800 dark:text-green-300',
    red: 'text-sm text-red-800 dark:text-red-300',
    yellow: 'text-sm text-yellow-800 dark:text-yellow-300',
    amber: 'text-sm text-amber-800 dark:text-amber-300',
    neutral: 'text-sm text-neutral-700 dark:text-neutral-300',
  },

  // Empty states
  emptyState: {
    container: 'text-center py-12',
    icon: 'w-12 h-12 text-neutral-400 mx-auto mb-4',
    title: 'text-lg font-medium text-neutral-900 dark:text-neutral-100 mb-2',
    description: 'text-neutral-600 dark:text-neutral-400 max-w-md mx-auto',
  },

  // Tag/badge containers
  tagContainer: 'flex flex-wrap gap-2',

  // Tags/badges
  tag: {
    blue: 'px-3 py-1 rounded-full text-xs font-medium bg-blue-100 text-blue-800 dark:bg-blue-900/30 dark:text-blue-200',
    green:
      'px-3 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-200',
    red: 'px-3 py-1 rounded-full text-xs font-medium bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-200',
    yellow:
      'px-3 py-1 rounded-full text-xs font-medium bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-200',
    purple:
      'px-3 py-1 rounded-full text-xs font-medium bg-purple-100 text-purple-800 dark:bg-purple-900/30 dark:text-purple-200',
    gray: 'px-3 py-1 rounded-full text-xs font-medium bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-200',
  },

  // Command/code tags
  codeTag: {
    green:
      'text-xs bg-green-100 dark:bg-green-900/40 text-green-800 dark:text-green-200 px-2 py-1 rounded font-mono',
    red: 'text-xs bg-red-100 dark:bg-red-900/40 text-red-800 dark:text-red-200 px-2 py-1 rounded font-mono',
    blue: 'text-xs bg-blue-100 dark:bg-blue-900/40 text-blue-800 dark:text-blue-200 px-2 py-1 rounded font-mono',
  },
} as const;

// Helper function to combine classes
export function cn(...classes: (string | undefined | false)[]): string {
  return classes.filter(Boolean).join(' ');
}
