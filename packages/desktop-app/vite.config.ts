import react from '@vitejs/plugin-react-swc';
import { defineConfig } from 'vite';
import eslint from 'vite-plugin-eslint';
import path from 'path';

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    // Only include ESLint during development, not during production builds
    ...(mode === 'development' ? [
      eslint({
        include: ['src/**/*.ts', 'src/**/*.tsx'],
        exclude: ['node_modules/**', 'dist/**', 'dist-electron/**'],
        failOnError: false,
        failOnWarning: false,
      })
    ] : []),
  ],
  esbuild: {
    sourcemap: mode === 'development', // Enable sourcemaps in development only
    minifyIdentifiers: mode === 'production',
    minifySyntax: mode === 'production',
    minifyWhitespace: mode === 'production',
    legalComments: 'none', // Remove comments in production
    treeShaking: true,
  },
  server: {
    port: parseInt(process.env.VITE_DESKTOP_APP_PORT || '5174'),
    strictPort: true,
    open: false, // Prevent auto-opening browser since we use Electron
    hmr: {
      port: parseInt(process.env.VITE_DESKTOP_APP_PORT || '5174'),
      overlay: true,
    },
    watch: {
      usePolling: true,
      interval: 100,
    },
    fs: {
      allow: [path.resolve(__dirname, '..')]
    },
    proxy: {
      '/api': {
        target: `http://localhost:${process.env.SERVER_PORT || '49117'}`,
        changeOrigin: true,
        secure: false,
      },
      '/system': {
        target: `http://localhost:${process.env.SERVER_PORT || '49117'}`,
        changeOrigin: true,
        secure: false,
      },
      '/mcp': {
        target: `http://localhost:${process.env.SERVER_PORT || '49117'}`,
        changeOrigin: true,
        secure: false,
      },
      '/agents': {
        target: `http://localhost:${process.env.SERVER_PORT || '49117'}`,
        changeOrigin: true,
        secure: false,
      },
      '/domains': {
        target: `http://localhost:${process.env.SERVER_PORT || '49117'}`,
        changeOrigin: true,
        secure: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: mode === 'development', // Enable sourcemaps in development only
    minify: mode === 'production' ? 'esbuild' : false, // Minify production builds
    target: 'esnext',
    rollupOptions: {
      output: {
        // Obfuscate chunk names in production
        manualChunks: mode === 'production' ? undefined : (id) => {
          if (id.includes('node_modules')) {
            return 'vendor';
          }
        },
        // Obfuscate output file names
        chunkFileNames: mode === 'production' ? 'assets/[hash].js' : 'assets/[name]-[hash].js',
        entryFileNames: mode === 'production' ? 'assets/[hash].js' : 'assets/[name]-[hash].js',
        assetFileNames: mode === 'production' ? 'assets/[hash].[ext]' : 'assets/[name]-[hash].[ext]',
      },
    },
    // Enable additional compression
    reportCompressedSize: true,
    chunkSizeWarningLimit: 1000,
  },
  base: './', // Use relative paths for Electron
  resolve: {
    alias: {
      '@/shared': path.resolve(__dirname, 'shared'),
      '@/components': path.resolve(__dirname, 'src/components'),
      '@/hooks': path.resolve(__dirname, 'src/hooks'),
      '@/pages': path.resolve(__dirname, 'src/pages'),
      '@/services': path.resolve(__dirname, 'src/services'),
      '@/stores': path.resolve(__dirname, 'src/stores'),
      '@/types': path.resolve(__dirname, 'src/types'),
      '@': path.resolve(__dirname, 'src'),
    },
  },
  optimizeDeps: {
    exclude: ['electron'],
  },
}));
