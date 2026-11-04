import react from '@vitejs/plugin-react-swc';
import { defineConfig } from 'vite';
import path from 'node:path';

// A bounded, task-owned component server; no API, auth or shared routing changes.
export default defineConfig({
  root: __dirname,
  plugins: [react()],
  cacheDir: '/tmp/aglit-2586-sprint-vite-cache',
  optimizeDeps: {
    entries: ['src/task-sprint-preview.tsx'],
    include: [
      'react',
      'react-dom/client',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      'lucide-react',
      'zustand',
    ],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, '../runtime-ui/src'),
      '@aglit-ai/shared-ui': path.resolve(__dirname, '../shared-ui/src/index.ts'),
      '@aglit-ai/public-api-client/browser-remote-session-client': path.resolve(
        __dirname,
        '../public-api-client/src/browser-remote-session-client.ts'
      ),
      '@aglit-ai/public-api-client/mobile-remote-session-client': path.resolve(
        __dirname,
        '../public-api-client/src/mobile-remote-session-client.ts'
      ),
      '@aglit-ai/public-api-client': path.resolve(__dirname, '../public-api-client/src/index.ts'),
      '@aglit-ai/types/device-metadata-refresh': path.resolve(
        __dirname,
        '../types/src/device-metadata-refresh.ts'
      ),
      '@aglit-ai/types/generated': path.resolve(__dirname, '../types/src/generated'),
      '@aglit-ai/types': path.resolve(__dirname, '../types/src/index.ts'),
      'micromark-util-symbol': path.resolve(
        __dirname,
        '../../node_modules/micromark-util-symbol/lib/default.js'
      ),
    },
    dedupe: ['react', 'react-dom'],
  },
  server: { host: '127.0.0.1', port: 6186, strictPort: true, open: false },
});
