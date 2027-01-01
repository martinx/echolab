import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const apiPort = process.env.ECHOLAB_API_PORT || '5176'
const apiTarget = `http://127.0.0.1:${apiPort}`

export default defineConfig({
  server: {
    host: '127.0.0.1',
    proxy: {
      '/api': {
        target: apiTarget,
        changeOrigin: false,
      },
      '/data': {
        target: apiTarget,
        changeOrigin: false,
      },
    },
  },
  plugins: [react()],
})
