/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./index.html", "./src/**/*.{ts,tsx,js,jsx}"],
  darkMode: 'class', // Enable class-based dark mode
  theme: { 
    extend: {
      colors: {
        // Warm beige/cream palette based on the image
        cream: {
          50: '#fdf9f0',
          100: '#fbf2e0',
          200: '#f6e2c1',
          300: '#f0d0a0',
          400: '#e8bc7f',
          500: '#dfa85e',
          600: '#d4943d',
          700: '#b6802f',
          800: '#926625',
          900: '#70521f',
        },
        warm: {
          50: '#faf8f5',
          100: '#f4f0e8',
          200: '#e8dfd0',
          300: '#d9ccb3',
          400: '#c7b592',
          500: '#b29d73',
          600: '#9d8559',
          700: '#826d47',
          800: '#6b583c',
          900: '#5a4a35',
        },
        accent: {
          yellow: '#f2d147', // The bright yellow from the circle
          'yellow-light': '#f5d65d',
          'yellow-dark': '#e8c43a',
        },
        // Dark mode variants
        'dark-bg': {
          50: '#1a1a1a',
          100: '#2d2d2d',
          200: '#404040',
          300: '#525252',
          400: '#737373',
          500: '#a3a3a3',
          600: '#d4d4d4',
          700: '#e5e5e5',
          800: '#f5f5f5',
          900: '#ffffff',
        },
        'dark-surface': {
          50: '#0f0f0f',
          100: '#1c1c1c',
          200: '#262626',
          300: '#404040',
          400: '#525252',
          500: '#737373',
          600: '#a3a3a3',
          700: '#d4d4d4',
          800: '#e5e5e5',
          900: '#f5f5f5',
        }
      }
    } 
  },
  plugins: [],
}
