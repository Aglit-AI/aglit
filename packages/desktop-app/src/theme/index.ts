export const theme = {
  fonts: {
    primary:
      'Inter Tight, Manrope, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif',
  },

  colors: {
    // Main background
    background: {
      light: 'bg-cream-50',
      dark: 'dark:bg-dark-bg-50',
    },

    // Text colors
    text: {
      primary: {
        light: 'text-warm-900',
        dark: 'dark:text-dark-bg-800',
      },
      secondary: {
        light: 'text-warm-700',
        dark: 'dark:text-dark-surface-700',
      },
      tertiary: {
        light: 'text-warm-600',
        dark: 'dark:text-dark-surface-600',
      },
    },

    // Input styling
    input: {
      background: {
        light: 'bg-cream-100/90',
        dark: 'dark:bg-dark-surface-200/90',
      },
      border: {
        light: 'border-warm-300',
        dark: 'dark:border-dark-surface-400',
      },
      placeholder: {
        light: 'placeholder:text-warm-600',
        dark: 'dark:placeholder:text-dark-surface-500',
      },
    },

    // Sidebar styling (should match input background)
    sidebar: {
      background: {
        light: 'bg-gradient-to-b from-cream-100/95 to-cream-200/95',
        dark: 'dark:from-dark-surface-200/95 dark:to-dark-surface-300/95',
      },
      border: {
        light: 'border-warm-300',
        dark: 'dark:border-dark-surface-400',
      },
    },

    // Button colors
    button: {
      primary: {
        background: 'bg-accent-yellow',
        text: 'text-warm-900',
      },
      secondary: {
        background: 'bg-warm-200',
        text: 'text-warm-800',
        hover: 'hover:bg-warm-300',
      },
    },

    // Accent colors
    accent: {
      yellow: 'accent-yellow',
      yellowLight: 'accent-yellow/20',
    },
  },

  // CSS classes for common combinations
  classes: {
    mainBackground: 'relative flex h-screen text-warm-900 dark:text-dark-bg-800',
    inputContainer:
      'relative rounded-[28px] border border-black/10 dark:border-dark-surface-400 bg-white/80 dark:bg-dark-surface-200/90 backdrop-blur shadow-xl p-4',
    input:
      'w-full h-16 rounded-2xl px-4 text-[15px] focus:outline-none placeholder:text-warm-600 dark:placeholder:text-dark-surface-500 bg-transparent text-warm-900 dark:text-dark-bg-800',
    sidebar:
      'h-full rounded-[32px] bg-gradient-to-b from-cream-100/95 to-cream-200/95 border border-black/10 dark:from-dark-surface-200/95 dark:to-dark-surface-300/95 dark:border-dark-surface-400 flex flex-col items-center py-4 gap-3 text-warm-800 dark:text-dark-bg-700 shadow-xl',
  },
};

// CSS variables for use in plain CSS/HTML
export const cssVariables = `
  --font-primary: Inter Tight, Manrope, ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica Neue, Arial, sans-serif;
  
  --color-background: #ffffff;
  --color-background-secondary: #f8f9fa;
  --color-text-primary: #495057;
  --color-text-secondary: #6c757d; 
  --color-text-tertiary: #adb5bd;
  --color-input-background: rgba(248, 249, 250, 0.9);
  --color-border: #dee2e6;
  --color-accent-yellow: #9ca3af;
  
  --shadow-xl: 0 20px 25px -5px rgb(0 0 0 / 0.1), 0 8px 10px -6px rgb(0 0 0 / 0.1);
  --rounded-2xl: 1rem;
  --rounded-3xl: 1.5rem;
`;

export default theme;
