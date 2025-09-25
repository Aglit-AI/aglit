import react from '@vitejs/plugin-react-swc'
import path from 'path'
import { defineConfig } from 'vite'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  base: '/',
  server: {
    port: parseInt(process.env.VITE_WEB_APP_PORT || '5173')
  },
  resolve: {
    alias: {
      '@aglit-ai/shared-ui': path.resolve(__dirname, '../shared-ui/src')
    }
  }
})
