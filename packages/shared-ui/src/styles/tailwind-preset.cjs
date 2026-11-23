/** Semantic utilities are adapters to appearance-palette.json, never a second palette. */
const color = role => `rgb(var(--aglit-color-${role}-rgb) / <alpha-value>)`;

module.exports = {
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        background: color('canvas'),
        foreground: color('text'),
        card: { DEFAULT: color('surface'), foreground: color('text') },
        popover: { DEFAULT: color('surface'), foreground: color('text') },
        primary: { DEFAULT: color('primary'), foreground: color('on-primary') },
        secondary: { DEFAULT: color('raised'), foreground: color('text') },
        muted: { DEFAULT: color('raised'), foreground: color('secondary') },
        accent: { DEFAULT: color('accent-surface'), foreground: color('text') },
        destructive: { DEFAULT: color('danger'), foreground: color('on-primary') },
        border: color('border'),
        input: color('border'),
        ring: color('focus'),
        success: color('success'),
        warning: color('warning'),
        danger: color('danger'),
        info: color('info'),
      },
    },
  },
};
