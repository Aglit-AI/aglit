/** @type {import('tailwindcss').Config} */
export default {
  content: {
    relative: true,
    files: [
      "./index.html",
      "./src/**/*.{js,ts,jsx,tsx}",
      "../shared-ui/src/**/*.{js,ts,jsx,tsx}",
      "../runtime-ui/src/components/tasks/{TaskCompactMetadata,TaskChecklistProgress}.tsx",
      "../host-setup-shared/src/ui/**/*.{js,ts,jsx,tsx}"
    ],
  },
  theme: {
    extend: {
      fontFamily: {
        sans: ['Manrope', 'system-ui', 'sans-serif'],
        display: ['Sora', 'system-ui', 'sans-serif'],
      },
    },
  },
  plugins: [],
}
