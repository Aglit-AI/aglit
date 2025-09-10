import react from '@vitejs/plugin-react-swc';
import { defineConfig } from 'vite';
import eslint from 'vite-plugin-eslint';

export default defineConfig({
  plugins: [
    react(),
    eslint({
      include: ['src/**/*.ts', 'src/**/*.tsx'],
      exclude: ['node_modules/**', 'dist/**', 'dist-electron/**'],
      failOnError: false,
      failOnWarning: false,
    }),
  ],
  server: {
    port: 5173,
    strictPort: true,
    open: false, // Prevent auto-opening browser since we use Electron
    hmr: {
      port: 5173,
      overlay: true,
    },
    watch: {
      usePolling: true,
      interval: 100,
    },
  },
  build: {
    outDir: 'dist',
  },
  base: './', // Use relative paths for Electron
  optimizeDeps: {
    exclude: ['electron'],
  },
});
