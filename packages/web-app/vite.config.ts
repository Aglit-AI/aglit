import react from '@vitejs/plugin-react-swc'
import { defineConfig } from 'vite'

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [
    react({
      jsxRuntime: 'automatic',
      // Ensure production JSX runtime in production builds
      ...(mode === 'production' && {
        jsxImportSource: undefined,
      }),
    })
  ],
  base: '/',
  server: {
    port: parseInt(process.env.VITE_WEB_APP_PORT || '5173'),
    proxy: {
      // Proxy API routes to Cloudflare Worker (production) or local dev server
      '/api': {
        target: process.env.PUBLIC_API_URL || 'https://aglit.ai',
        changeOrigin: true,
        secure: false,
      },
      '/chat': {
        target: process.env.REMOTE_CHAT_URL || 'https://app.aglit.ai',
        changeOrigin: true,
        secure: false,
      },
    },
  },
  resolve: {
    alias: {
    }
  },
  define: {
    // Ensure React production mode - critical for removing debug info
    'process.env.NODE_ENV': JSON.stringify(mode === 'production' ? 'production' : 'development'),
    '__DEV__': JSON.stringify(mode !== 'production'),
  },
  build: {
    // Use esbuild for faster builds, it strips debug info automatically
    minify: 'esbuild',
    sourcemap: false, // Don't generate source maps in production
  },
  esbuild: {
    // Remove console logs and debugger in production
    ...(mode === 'production' && {
      drop: ['console', 'debugger'],
    }),
  },
}))
