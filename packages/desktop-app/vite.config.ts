import react from '@vitejs/plugin-react-swc';
import { defineConfig, loadEnv } from 'vite';
import path from 'path';

const reactPath = path.resolve(__dirname, 'node_modules/react');
const reactDomPath = path.resolve(__dirname, 'node_modules/react-dom');

export default defineConfig(({ mode }) => {
  // Load env file based on mode
  const env = loadEnv(mode, process.cwd(), '');

  // Use bundled env vars for production builds
  const isBundledBuild = mode === 'production';
  const serverPort = isBundledBuild
    ? env.SERVER_PORT_BUNDLED || env.SERVER_PORT || '49217'
    : env.SERVER_PORT || '49117';
  const apiBaseUrl = isBundledBuild
    ? env.VITE_API_BASE_URL_BUNDLED || `http://localhost:${serverPort}`
    : env.VITE_API_BASE_URL || `http://localhost:${serverPort}`;
  const desktopPort = isBundledBuild
    ? env.VITE_DESKTOP_APP_PORT_BUNDLED || '5274'
    : env.VITE_DESKTOP_APP_PORT || '5174';

  console.log(`📦 Vite config (mode: ${mode}):`);
  console.log(`   API Base URL: ${apiBaseUrl}`);
  console.log(`   Server Port: ${serverPort}`);
  console.log(`   Desktop Port: ${desktopPort}`);

  return {
    logLevel: 'warn', // Only show warnings and errors, hide transformation logs
    plugins: [
      react(),
      // ESLint disabled during dev for faster HMR - run separately with pnpm run lint
    ],
    // Define environment variables that will be injected into the frontend
    define: {
      'import.meta.env.VITE_API_BASE_URL': JSON.stringify(apiBaseUrl),
      'import.meta.env.VITE_API_PORT': JSON.stringify(serverPort),
    },
    esbuild: {
      sourcemap: false, // Disable sourcemaps for faster dev builds
      minifyIdentifiers: mode === 'production',
      minifySyntax: mode === 'production',
      minifyWhitespace: mode === 'production',
      legalComments: 'none', // Remove comments in production
      treeShaking: true,
      logLevel: 'error', // Reduce console noise
    },
    server: {
      port: parseInt(desktopPort),
      strictPort: true,
      open: false, // Prevent auto-opening browser since we use Electron
      hmr: {
        port: parseInt(desktopPort),
        overlay: true,
      },
      watch: {
        // Use native file watching for better performance
        usePolling: false,
        ignored: ['**/__tests__/**', '**/*.test.*', '**/*.spec.*', '**/tests/**'],
      },
      fs: {
        allow: [path.resolve(__dirname, '..')],
      },
      proxy: {
        '/api': {
          target: `http://localhost:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/system': {
          target: `http://localhost:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/mcp': {
          target: `http://localhost:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/agents': {
          target: `http://localhost:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/domains': {
          target: `http://localhost:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/session-assets': {
          target: `http://localhost:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/public': {
          target: `http://localhost:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/user': {
          target: `http://localhost:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/session-live-streams': {
          target: `http://localhost:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/provider-invocations': {
          target: `http://localhost:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
        '/oauth': {
          target: `http://localhost:${serverPort}`,
          changeOrigin: true,
          secure: false,
        },
      },
    },
    build: {
      outDir: 'dist',
      sourcemap: false, // Disable for faster builds
      minify: mode === 'production' ? 'esbuild' : false, // Minify production builds
      target: 'esnext',
      rollupOptions: {
        output: {
          // Obfuscate chunk names in production
          manualChunks:
            mode === 'production'
              ? undefined
              : id => {
                  if (id.includes('node_modules')) {
                    return 'vendor';
                  }
                },
          // Obfuscate output file names
          chunkFileNames: mode === 'production' ? 'assets/[hash].js' : 'assets/[name]-[hash].js',
          entryFileNames: mode === 'production' ? 'assets/[hash].js' : 'assets/[name]-[hash].js',
          assetFileNames:
            mode === 'production' ? 'assets/[hash].[ext]' : 'assets/[name]-[hash].[ext]',
        },
      },
      // Enable additional compression
      reportCompressedSize: true,
      chunkSizeWarningLimit: 1000,
    },
    base: './', // Use relative paths for Electron
    resolve: {
      alias: {
        react: reactPath,
        'react-dom': reactDomPath,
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
      // Enable dependency pre-bundling for faster dev startup
      esbuildOptions: {
        target: 'esnext',
      },
    },
    // Enable better caching for faster rebuilds
    cacheDir: 'node_modules/.vite',
  };
});
