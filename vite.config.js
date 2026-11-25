import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// In dev, Vite forwards API calls and uploaded files to the backend (npm run server).
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:3001',
      '/uploads': 'http://127.0.0.1:3001',
    },
  },
})
